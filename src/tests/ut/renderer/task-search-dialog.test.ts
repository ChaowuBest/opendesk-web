import { afterEach, beforeAll, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { TaskSearchDialog } from '../../../renderer/components/taskSearchDialog.js';

let dialog: TaskSearchDialog;
let indexChanged: (unavailable?: boolean) => void;
beforeAll(() => {
    const { window } = parseHTML('<html><body></body></html>');
    Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement });
    Object.assign(window.HTMLElement.prototype, {
        showModal() {
            this.setAttribute('open', '');
        },
        close() {
            // 与真实 <dialog> 一致：仅在 open 时移除 open 属性并排队 close 事件
            if (!this.hasAttribute('open')) return;
            this.removeAttribute('open');
            this.dispatchEvent(new window.Event('close'));
        }
    });
});
afterEach(() => {
    dialog?.destroy();
    jest.useRealTimers();
});
const hit = (id: string) => ({
    taskId: id,
    title: '历史任务',
    workspace: '/work/OpenDesk',
    snippet: '创建内容',
    messageId: 'm1',
    priority: 0
});
const response = (id: string) => ({ items: [hit(id)], hasMore: false, indexing: false, failedTasks: 0 });
const setup = (search: any) => {
    dialog = new TaskSearchDialog({
        getTasks: () => [
            { task_id: 'one', task_name: 'one' },
            { task_id: 'two', task_name: 'two' }
        ],
        search,
        subscribe: (callback) => {
            indexChanged = callback;
            return () => {
                indexChanged = () => {};
            };
        },
        open: async () => {},
        translate: (key) => key
    });
    dialog.show();
    return document.querySelector('dialog input') as HTMLInputElement;
};
const input = (element: HTMLInputElement, value: string) => {
    element.value = value;
    element.dispatchEvent(new window.Event('input'));
};
test('ignores old requests and highlights the current query', async () => {
    jest.useFakeTimers({ legacyFakeTimers: true });
    let first: (value: any) => void;
    const search = jest
        .fn<any>()
        .mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    first = resolve;
                })
        )
        .mockResolvedValue(response('two'));
    const element = setup(search);
    input(element, 'first');
    jest.advanceTimersByTime(150);
    input(element, '创建');
    jest.advanceTimersByTime(150);
    await Promise.resolve();
    await Promise.resolve();
    first!(response('one'));
    await Promise.resolve();
    await Promise.resolve();
    expect(document.querySelector('[data-task-id="two"]')).not.toBeNull();
    expect(document.querySelector('[data-task-id="one"]')).toBeNull();
    expect(document.querySelector('dialog mark')?.textContent).toBe('创建');
});
test('matches wildcards without a toggle and treats escaped wildcards as literal text', async () => {
    jest.useFakeTimers({ legacyFakeTimers: true });
    const search = jest.fn<any>().mockResolvedValue({
        ...response('two'),
        items: [{ ...hit('two'), snippet: '正文 o__e' }]
    });
    const element = setup(search);
    input(element, 'o*e');
    expect(document.querySelector('dialog [aria-pressed]')).toBeNull();
    expect(document.querySelector('[data-task-id="one"] mark')?.textContent).toBe('one');
    jest.advanceTimersByTime(150);
    await Promise.resolve();
    await Promise.resolve();
    expect(search).toHaveBeenCalledWith('o*e', 20);
    expect(document.querySelector('[data-task-id="two"] .od-task-search-snippet mark')?.textContent).toBe('o__e');
    search.mockResolvedValue({ ...response('two'), items: [{ ...hit('two'), snippet: 'literal o*e?' }] });
    input(element, 'o\\*e\\?');
    expect(document.querySelector('[data-task-id="one"]')).toBeNull();
    expect(document.querySelector('[data-task-id="two"]')).toBeNull();
    jest.advanceTimersByTime(150);
    await Promise.resolve();
    await Promise.resolve();
    expect(search).toHaveBeenLastCalledWith('o\\*e\\?', 20);
    expect(document.querySelector('[data-task-id="two"] .od-task-search-snippet mark')?.textContent).toBe('o*e?');
});
test('highlights the shortest wildcard match in a result snippet', async () => {
    jest.useFakeTimers({ legacyFakeTimers: true });
    const search = jest.fn<any>().mockResolvedValue({
        ...response('two'),
        items: [{ ...hit('two'), snippet: '/too-long.doc 和 /work/新建.docx' }]
    });
    const element = setup(search);
    input(element, '/*.doc');
    jest.advanceTimersByTime(150);
    await Promise.resolve();
    await Promise.resolve();
    const marks = document.querySelectorAll('[data-task-id="two"] .od-task-search-snippet mark');
    expect([...marks].map((mark) => mark.textContent)).toEqual(['/新建.doc']);
});
test('does not search while composing and stops querying after closing', () => {
    jest.useFakeTimers({ legacyFakeTimers: true });
    const search = jest.fn<any>().mockResolvedValue(response('one'));
    const element = setup(search);
    element.dispatchEvent(new window.Event('compositionstart'));
    input(element, 'chuang');
    jest.advanceTimersByTime(500);
    expect(search).not.toHaveBeenCalled();
    element.value = '创建';
    element.dispatchEvent(new window.Event('compositionend'));
    dialog.hide();
    jest.advanceTimersByTime(500);
    expect(search).not.toHaveBeenCalled();
});

test('shows cached results immediately while refreshing, then ends loading', async () => {
    jest.useFakeTimers({ legacyFakeTimers: true });
    let complete: (value: any) => void;
    const search = jest
        .fn<any>()
        .mockResolvedValueOnce(response('one'))
        .mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    complete = resolve;
                })
        );
    const element = setup(search);
    input(element, '创建');
    jest.advanceTimersByTime(150);
    await Promise.resolve();
    await Promise.resolve();
    dialog.hide();
    dialog.show();
    expect(document.querySelector('[data-task-id="one"]')).not.toBeNull();
    expect((document.querySelector('.od-task-search-spinner') as HTMLElement).hidden).toBe(false);
    jest.advanceTimersByTime(150);
    complete!(response('two'));
    await Promise.resolve();
    await Promise.resolve();
    expect((document.querySelector('.od-task-search-spinner') as HTMLElement).hidden).toBe(true);
    expect(document.querySelector('[data-task-id="one"]')).toBeNull();
    expect(document.querySelector('[data-task-id="two"]')).not.toBeNull();
});

test('keeps partial results actionable and distinguishes incomplete coverage from no matches', async () => {
    jest.useFakeTimers({ legacyFakeTimers: true });
    const search = jest.fn<any>().mockResolvedValue({ ...response('one'), indexing: true });
    const element = setup(search);
    input(element, '创建');
    jest.advanceTimersByTime(150);
    await Promise.resolve();
    await Promise.resolve();
    expect((document.querySelector('[data-task-id="one"]') as HTMLButtonElement).disabled).toBe(false);
    expect(document.querySelector('.od-task-search-status')?.textContent).toBe('renderer.taskSearch.indexing');
    search.mockResolvedValue({ ...response('one'), items: [], failedTasks: 1 });
    indexChanged();
    await Promise.resolve();
    await Promise.resolve();
    expect(document.querySelector('.od-task-search-status')?.textContent).toBe('renderer.taskSearch.incomplete');
    indexChanged(true);
    expect(document.querySelector('.od-task-search-status')?.textContent).toContain('renderer.taskSearch.error');
    expect((document.querySelector('.od-task-search-spinner') as HTMLElement).hidden).toBe(true);
});

test('preserves a live title match before its first save has reached the index', async () => {
    jest.useFakeTimers({ legacyFakeTimers: true });
    const search = jest.fn<any>().mockResolvedValue({ ...response('one'), items: [] });
    const element = setup(search);
    input(element, 'one');
    jest.advanceTimersByTime(150);
    await Promise.resolve();
    await Promise.resolve();
    expect(document.querySelector('[data-task-id="one"]')).not.toBeNull();
    expect(document.querySelector('.od-task-search-status')?.textContent).toBe('');
});

test('list updates cannot postpone a query and index changes refresh without polling', async () => {
    jest.useFakeTimers({ legacyFakeTimers: true });
    const search = jest.fn<any>().mockResolvedValue(response('one'));
    const element = setup(search);
    input(element, '创建');
    for (let i = 0; i < 20; i++) {
        jest.advanceTimersByTime(100);
        document.dispatchEvent(new window.Event('task-list-updated'));
        await Promise.resolve();
        await Promise.resolve();
    }
    expect(search).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-task-id="one"]')).not.toBeNull();
    jest.advanceTimersByTime(60000);
    expect(search).toHaveBeenCalledTimes(1);
    search.mockResolvedValue(response('two'));
    indexChanged();
    await Promise.resolve();
    await Promise.resolve();
    expect(search).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-task-id="two"]')).not.toBeNull();
    dialog.hide();
    indexChanged();
    expect(search).toHaveBeenCalledTimes(2);
});

test('the first Esc starts the exit transition and removes the dialog and scrim when it ends', () => {
    const search = jest.fn<any>().mockResolvedValue(response('one'));
    setup(search);
    const element = document.querySelector('dialog')!;
    const scrim = document.querySelector('.od-task-search-scrim')!;
    expect(element.classList.contains('is-visible')).toBe(true);
    expect(scrim.classList.contains('is-visible')).toBe(true);
    element.dispatchEvent(new window.Event('cancel', { cancelable: true }));
    expect(element.classList.contains('is-visible')).toBe(false);
    expect(scrim.classList.contains('is-visible')).toBe(false);
    expect(element.hasAttribute('open')).toBe(true);
    const transition = () =>
        Object.assign(new window.Event('transitionend', { bubbles: true }), { propertyName: 'opacity' });
    element.querySelector('input')!.dispatchEvent(transition());
    expect(element.isConnected).toBe(true);
    element.dispatchEvent(transition());
    expect(element.hasAttribute('open')).toBe(false);
    expect(element.isConnected).toBe(false);
    expect(scrim.isConnected).toBe(false);
});

test('reopening during the exit transition keeps the same dialog and scrim', () => {
    jest.useFakeTimers({ legacyFakeTimers: true });
    setup(jest.fn());
    const element = document.querySelector('dialog')!;
    const scrim = document.querySelector('.od-task-search-scrim');
    dialog.hide();
    dialog.show();
    jest.advanceTimersByTime(500);
    expect(document.querySelector('dialog')).toBe(element);
    expect(element.hasAttribute('open')).toBe(true);
    expect(element.classList.contains('is-visible')).toBe(true);
    expect(document.querySelectorAll('.od-task-search-scrim')).toHaveLength(1);
    expect(document.querySelector('.od-task-search-scrim')).toBe(scrim);
});

test('closes immediately when reduced motion is requested', () => {
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: true }) });
    try {
        setup(jest.fn());
        dialog.hide();
        expect(document.querySelector('dialog')).toBeNull();
        expect(document.querySelector('.od-task-search-scrim')).toBeNull();
    } finally {
        Reflect.deleteProperty(window, 'matchMedia');
    }
});

test('reopens after the dialog was closed natively without hide()', () => {
    const search = jest.fn<any>().mockResolvedValue(response('one'));
    setup(search);
    const element = document.querySelector('dialog')!;
    // 模拟 Chromium 对连续 Esc 的强制关闭：绕过 hide()，open 移除并触发 close 事件
    element.close();
    element.dispatchEvent(new window.Event('close'));
    dialog.show();
    expect(document.querySelector('dialog')?.hasAttribute('open')).toBe(true);
    expect(document.querySelector('dialog')?.isConnected).toBe(true);
});

test('ignores backdrop clicks within the opening guard window', () => {
    jest.useFakeTimers({ legacyFakeTimers: true });
    const search = jest.fn<any>().mockResolvedValue(response('one'));
    setup(search);
    const element = document.querySelector('dialog')!;
    const clickOutside = () => {
        const event = new window.Event('click', { bubbles: true });
        Object.assign(event, { clientX: 9999, clientY: 9999 });
        element.dispatchEvent(event);
    };
    // 双击搜索框的第二次点击会落在刚打开浮层的遮罩上，保护期内应被忽略
    clickOutside();
    expect(element.hasAttribute('open')).toBe(true);
    jest.advanceTimersByTime(400);
    clickOutside();
    expect(element.classList.contains('is-visible')).toBe(false);
    expect(element.hasAttribute('open')).toBe(true);
    jest.runOnlyPendingTimers();
    expect(element.hasAttribute('open')).toBe(false);
    expect(element.isConnected).toBe(false);
});
