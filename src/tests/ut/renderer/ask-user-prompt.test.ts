import { describe, expect, jest, test, beforeAll, beforeEach, afterEach } from '@jest/globals';
import { parseHTML } from 'linkedom';

type AskUserRequestData = {
    questions: {
        question: string;
        header: string;
        options: { label: string; description: string }[];
        multiple?: boolean;
    }[];
    taskId: string;
    taskName: string | null;
};

type AskUserRequestCallback = (requestId: string, data: AskUserRequestData) => void;

describe('ask-user-prompt component', () => {
    const requestCallbacks = new Set<AskUserRequestCallback>();
    const dismissCallbacks = new Set<(requestId: string) => void>();
    let respondAskUser: jest.Mock;

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            CustomEvent: window.CustomEvent,
            customElements: window.customElements,
            requestAnimationFrame: (callback: FrameRequestCallback) => {
                callback(0);
                return 0;
            },
            cancelAnimationFrame: () => undefined
        });

        await import('../../../renderer/components/askUserPrompt');
    });

    beforeEach(() => {
        requestCallbacks.clear();
        dismissCallbacks.clear();
        respondAskUser = jest.fn();
        document.body.innerHTML = '';
        window.askUserAPI = {
            onAskUserRequest: (callback: AskUserRequestCallback) => {
                requestCallbacks.add(callback);
            },
            offAskUserRequest: (callback: AskUserRequestCallback) => {
                requestCallbacks.delete(callback);
            },
            onAskUserDismiss: (callback) => {
                dismissCallbacks.add(callback);
            },
            offAskUserDismiss: (callback) => {
                dismissCallbacks.delete(callback);
            },
            respondAskUser
        };
    });

    afterEach(() => {
        jest.useRealTimers();
        document.body.innerHTML = '';
    });

    function buildRequest(): AskUserRequestData {
        return {
            questions: [
                {
                    question: '选择一个方案',
                    header: '方案',
                    multiple: true,
                    options: [
                        { label: '方案 A', description: 'a' },
                        { label: '方案 B', description: 'b' }
                    ]
                }
            ],
            taskId: 'task-parent',
            taskName: null
        };
    }

    test('multi-select flow responds with selected labels', () => {
        const prompt = document.createElement('ask-user-prompt');
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);

        for (const callback of requestCallbacks) {
            callback('ask-1', buildRequest());
        }

        const optionA = prompt.querySelector<HTMLButtonElement>('[data-option-index="0"]');
        expect(optionA).not.toBeNull();
        optionA!.click();

        const confirmBtn = prompt.querySelector<HTMLButtonElement>('#ask-confirm-btn');
        expect(confirmBtn).not.toBeNull();
        expect(confirmBtn!.textContent).toContain('1 项');
        confirmBtn!.click();

        expect(respondAskUser).toHaveBeenCalledWith('ask-1', {
            answers: { 0: ['方案 A'] },
            cancelled: false
        });
    });

    test('renders theme tokens instead of light-only palette classes so dark mode adapts', () => {
        const prompt = document.createElement('ask-user-prompt');
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);

        for (const callback of requestCallbacks) {
            callback('ask-1', buildRequest());
        }

        const html = prompt.innerHTML;
        // 深浅色自适应依赖 html[data-theme] 切换的语义 token（theme.css）；
        // 硬编码 Tailwind 浅色类在深色模式下无法跟随主题，禁止回归。
        const palette = /(?:bg|text|border|ring|from|placeholder)-(?:gray|slate|blue|amber|emerald|red|purple)-\d/;
        expect(palette.test(html)).toBe(false);
        expect(html).not.toContain('bg-white');
        expect(html).not.toContain('to-white');
        expect(html).toContain('var(--chat-');
        expect(html).toContain('var(--od-');
        // 面板底色/描边走 panel 渐变 token（浅色恢复 blue-50 渐变原观感，深色为低透明度渐变）
        expect(html).toContain('var(--panel-blue-bg)');
        expect(html).toContain('var(--panel-blue-border)');
        expect(html).toContain('var(--panel-blue-divider)');
    });

    test('本地回答及 dismiss 后快速追问仍可显示并正常关闭', () => {
        jest.useFakeTimers();
        const prompt = document.createElement('ask-user-prompt');
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);
        for (const callback of requestCallbacks) callback('ask-1', buildRequest());
        prompt.querySelector<HTMLButtonElement>('[data-option-index="0"]')!.click();
        prompt.querySelector<HTMLButtonElement>('#ask-confirm-btn')!.click();
        for (const callback of dismissCallbacks) callback('ask-1');
        for (const callback of requestCallbacks) callback('ask-2', buildRequest());
        jest.advanceTimersByTime(200);
        expect(prompt.querySelector('#ask-user-panel')).not.toBeNull();
        expect((prompt as any)._requestId).toBe('ask-2');
        for (const callback of dismissCallbacks) callback('ask-2');
        jest.advanceTimersByTime(200);
        expect(prompt.querySelector('#ask-user-panel')).toBeNull();
    });
});
