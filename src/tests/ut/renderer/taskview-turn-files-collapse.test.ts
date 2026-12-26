import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { confirmModalMockShim } from '../../confirmModalMock.js';

/**
 * 逻辑 turn 尾部「本轮涉及的文件」卡片的折叠行为：
 * 胶囊排版超过两行时折叠（只露前两行），点击卡片或右上角切换按钮展开/收起，
 * 点击文件胶囊仍然走预览、不触发折叠切换。
 */
describe('task-view 文件卡片折叠', () => {
    let TaskViewClass: any;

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
        window.systemInfo = { isWindows: false, homePath: '' };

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
    });

    /** 建一条含文件卡片的消息容器（消息 id 与卡片 id 对齐，便于点击后回写披露状态） */
    function mountCard(editedCount: number, mentionedCount = 0) {
        const taskView: any = new TaskViewClass();
        taskView.task_id = 'task-turn-files-collapse';
        taskView._taskWorkspace = '/repo';
        taskView._historyGoalEvaluationRecords = [];
        const edited = Array.from({ length: editedCount }, (_, index) => `/repo/src/e${index}.ts`);
        const mentioned = Array.from({ length: mentionedCount }, (_, index) => `/repo/doc/m${index}.md`);
        const message = {
            role: 'assistant',
            message_id: 'a1',
            content: [
                {
                    type: 'tool_call',
                    toolcalls: [{ id: 'c1', tool_name: 'writeFile', status: 'success', modified_files: edited }],
                    rendered: '<div class="od-inline-toolcall-container">tool card</div>'
                },
                ...(mentioned.length > 0
                    ? [
                          {
                              type: 'text',
                              text: '参考文档',
                              rendered: `<p>${mentioned
                                  .map(
                                      (file) =>
                                          `<button class="od-file-pill" data-type="text" data-open-preview="${file}">x</button>`
                                  )
                                  .join('')}</p>`
                          }
                      ]
                    : [])
            ]
        };
        const html = (() => {
            taskView._historyMessages = [message];
            return taskView._renderHistoryRangeToHtml(0, 1, {}) as string;
        })();
        // 历史渲染只输出消息片段，外层容器由宿主提供：这里手工补齐 id 供点击路径读取
        const host = document.createElement('div');
        host.innerHTML = `<div id="message-content-a1">${html}</div>`;
        document.body.appendChild(host);
        const card = host.querySelector('.od-turn-files') as HTMLElement;
        Object.defineProperty(card.querySelector('.od-turn-files-body'), 'clientWidth', {
            value: 300,
            configurable: true
        });
        return { taskView, card, host, message };
    }

    /** 给卡片里的胶囊按行号打上模拟的排版坐标（每行 25px，一行最多 2 个） */
    function layoutChips(card: HTMLElement, perRow = 2) {
        const chips = [...card.querySelectorAll('.od-turn-files-chip')] as HTMLElement[];
        chips.forEach((chip, index) => {
            const top = Math.floor(index / perRow) * 25;
            chip.getBoundingClientRect = () =>
                ({ top, bottom: top + 19, height: 19, left: 0, right: 80, width: 80, x: 0, y: top }) as DOMRect;
        });
        return chips;
    }

    test('渲染出带 SVG 图标与可见文字标注的切换按钮，默认折叠态', () => {
        const { card } = mountCard(3);
        const toggle = card.querySelector('[data-turn-files-toggle]') as HTMLElement;
        expect(toggle).toBeTruthy();
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(toggle.querySelector('svg')).toBeTruthy();
        // 按钮既有图标也有文字标注，折叠态显示「展开」
        expect(toggle.textContent?.trim()).toBe('展开');
        expect(card.classList.contains('is-expanded')).toBe(false);
    });

    test('收起态末尾渲染「等 N 个」标记，N 为文件总数', () => {
        const { card } = mountCard(5, 2); // 7 个文件
        layoutChips(card, 2);
        TaskViewClass.syncTurnFilesCards([card]);

        const more = card.querySelector('[data-turn-files-more]') as HTMLElement;
        expect(more).toBeTruthy();
        expect(more.textContent).toBe('等 7 个');
        // 标记紧跟在最后一个可见胶囊之后（同一行末尾），而不是甩到卡片最下方
        const chips = [...card.querySelectorAll('.od-turn-files-chip')] as HTMLElement[];
        const visible = chips.filter((chip) => !chip.hasAttribute('data-turn-files-row-hidden'));
        expect(visible[visible.length - 1].nextElementSibling).toBe(more);
    });

    test('标记与胶囊同行（top 有亚像素差）时视为同行，不会再多收一个胶囊', () => {
        const { card } = mountCard(5); // 5 个胶囊 → 3 行，前两行 4 个可见
        layoutChips(card, 2);
        // 给标记一个与同行胶囊相差 0.3px 的 top：真实浏览器里胶囊与标记的垂直对齐
        // 不同（字重/行高），top 不会严格相等，不能按严格相等判断是否换行
        const more = card.querySelector('[data-turn-files-more]') as HTMLElement;
        const markerRect = (top: number) =>
            ({ top, bottom: top + 19, height: 19, left: 0, right: 40, width: 40, x: 0, y: top }) as DOMRect;
        more.getBoundingClientRect = () => {
            const prev = more.previousElementSibling as HTMLElement | null;
            const base = prev?.getBoundingClientRect?.().top ?? 0;
            return markerRect(base + 0.3);
        };
        TaskViewClass.syncTurnFilesCards([card]);

        const chips = [...card.querySelectorAll('.od-turn-files-chip')] as HTMLElement[];
        const visible = chips.filter((chip) => !chip.hasAttribute('data-turn-files-row-hidden'));
        // 前两行 4 个胶囊都保持可见，没有因为亚像素差被误收起
        expect(visible.length).toBe(4);
        expect(more.previousElementSibling).toBe(visible[visible.length - 1]);
    });

    test.each([170, 90])('剩余宽度不足时为数量标记留出空间，容器宽度 %i', (width) => {
        const { card } = mountCard(5);
        const more = card.querySelector('[data-turn-files-more]') as HTMLElement;
        const row = card.querySelector('.od-turn-files-chips') as HTMLElement;
        row.getBoundingClientRect = () => ({ left: 0, right: width, width }) as DOMRect;
        more.getBoundingClientRect = () => ({ top: 100, width: 40, height: 19 }) as DOMRect;
        const chips = layoutChips(card, width === 170 ? 2 : 1);
        for (const [i, chip] of chips.entries()) {
            const rect = chip.getBoundingClientRect();
            chip.getBoundingClientRect = () => ({ ...rect, right: width === 170 && i % 2 ? 166 : 80 });
        }
        TaskViewClass.syncTurnFilesCards([card]);

        const visible = chips.filter((chip) => !chip.hasAttribute('data-turn-files-row-hidden'));
        expect(visible).toHaveLength(width === 170 ? 3 : 1);
        expect(more.closest('[data-turn-files-row-hidden]')).toBeNull();
        expect(card.contains(more)).toBe(true);
    });

    test('不折叠的卡片把「等 N 个」标记放回 body 末尾', () => {
        const { card } = mountCard(3); // 3 个文件 → 2 行以内
        layoutChips(card, 2);
        TaskViewClass.syncTurnFilesCards([card]);

        const more = card.querySelector('[data-turn-files-more]') as HTMLElement;
        expect(card.classList.contains('is-collapsible')).toBe(false);
        // 标记仍在 DOM 里（CSS 在非折叠态隐藏它），下次改宽度还能再次使用
        expect(more).toBeTruthy();
        expect(more.parentElement?.classList.contains('od-turn-files-body')).toBe(true);
    });

    test('超过两行时标记 is-collapsible，并把第三行起的胶囊与整组隐藏', () => {
        const { card } = mountCard(5);
        const chips = layoutChips(card, 2); // 5 个胶囊 → 3 行
        TaskViewClass.syncTurnFilesCards([card]);

        expect(card.classList.contains('is-collapsible')).toBe(true);
        // 前两行（索引 0-3）保持可见，第三行（索引 4）被隐藏
        expect(chips.slice(0, 4).some((chip) => chip.hasAttribute('data-turn-files-row-hidden'))).toBe(false);
        expect(chips[4].hasAttribute('data-turn-files-row-hidden')).toBe(true);
    });

    test('两行以内不折叠，也不显示切换按钮', () => {
        const { card } = mountCard(4);
        layoutChips(card, 2); // 4 个胶囊 → 2 行
        TaskViewClass.syncTurnFilesCards([card]);

        expect(card.classList.contains('is-collapsible')).toBe(false);
        expect(card.querySelectorAll('[data-turn-files-row-hidden]').length).toBe(0);
    });

    test('不可见时跳过测量，显示后测一次，同宽时复用布局', () => {
        const { card } = mountCard(5);
        const body = card.querySelector('.od-turn-files-body')!;
        const chips = layoutChips(card);
        const read = jest.spyOn(chips[0], 'getBoundingClientRect');
        Object.defineProperty(body, 'clientWidth', { value: 0, configurable: true });
        TaskViewClass.syncTurnFilesCards([card]);
        expect(read).not.toHaveBeenCalled();
        Object.defineProperty(body, 'clientWidth', { value: 200 });
        TaskViewClass.syncTurnFilesCards([card]);
        TaskViewClass.syncTurnFilesCards([card]);
        expect(read).toHaveBeenCalledTimes(1);
    });

    test('点击卡片展开并切换按钮状态，再点击收起', () => {
        const { taskView, card } = mountCard(5);
        layoutChips(card, 2);
        TaskViewClass.syncTurnFilesCards([card]);
        const toggle = card.querySelector('[data-turn-files-toggle]') as HTMLElement;

        taskView._handleTurnFilesClick({ target: card, preventDefault: () => {} });
        expect(card.classList.contains('is-expanded')).toBe(true);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        // 展开后按钮文案切换为「收起文件列表」，可见文字同步切到「收起」
        expect(toggle.getAttribute('aria-label')).toBe('收起文件列表');
        expect(toggle.querySelector('.od-turn-files-toggle-text')?.textContent).toBe('收起');

        taskView._handleTurnFilesClick({ target: toggle, preventDefault: () => {} });
        expect(card.classList.contains('is-expanded')).toBe(false);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(toggle.getAttribute('aria-label')).toBe('展开文件列表');
        expect(toggle.querySelector('.od-turn-files-toggle-text')?.textContent).toBe('展开');
    });

    test('点击文件胶囊不触发折叠切换', () => {
        const { taskView, card } = mountCard(5);
        const chips = layoutChips(card, 2);
        TaskViewClass.syncTurnFilesCards([card]);

        taskView._handleTurnFilesClick({ target: chips[0], preventDefault: () => {} });
        expect(card.classList.contains('is-expanded')).toBe(false);
    });

    test('不折叠的卡片点击不产生展开态', () => {
        const { taskView, card } = mountCard(2);
        layoutChips(card, 2);
        TaskViewClass.syncTurnFilesCards([card]);

        taskView._handleTurnFilesClick({ target: card, preventDefault: () => {} });
        expect(card.classList.contains('is-expanded')).toBe(false);
    });

    test('展开态回写到消息披露状态，重渲染后保持展开', () => {
        const { taskView, card } = mountCard(5);
        layoutChips(card, 2);
        TaskViewClass.syncTurnFilesCards([card]);

        taskView._handleTurnFilesClick({ target: card, preventDefault: () => {} });
        const state = taskView._assistantDisclosureStateByMessage.get('a1');
        expect(state?.get('turn-files')).toBe(true);

        const html = taskView._renderAssistantOutputHtml(
            [{ type: 'tool_call', toolcalls: [{ modified_files: ['/repo/src/a.ts'] }] }],
            { messageId: 'a1', disclosureState: state }
        ) as string;
        expect(html).toContain('od-turn-files is-expanded');
    });
});
