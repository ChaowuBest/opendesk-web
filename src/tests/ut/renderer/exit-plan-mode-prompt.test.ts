import { describe, expect, jest, test, beforeAll, beforeEach, afterEach } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { readFileSync, readdirSync } from 'node:fs';
import type { RendererLocalePackSnapshot } from '../../../renderer/locale.js';

type ExitPlanModeRequestData = {
    planContent: string;
    planFilePath: string;
    taskId?: string;
};
type ExitPlanModeRequestCallback = (requestId: string, data: ExitPlanModeRequestData) => void;

describe('exit-plan-mode-prompt component', () => {
    const requestCallbacks = new Set<ExitPlanModeRequestCallback>();
    const dismissCallbacks = new Set<(requestId: string) => void>();
    let respondExitPlanMode: jest.Mock;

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
        await import('../../../renderer/components/exitPlanModePrompt');
    });

    beforeEach(() => {
        requestCallbacks.clear();
        dismissCallbacks.clear();
        document.body.innerHTML = '';
        respondExitPlanMode = jest.fn();
        window.exitPlanModeAPI = {
            onExitPlanModeRequest: (callback: ExitPlanModeRequestCallback) => {
                requestCallbacks.add(callback);
            },
            offExitPlanModeRequest: (callback: ExitPlanModeRequestCallback) => {
                requestCallbacks.delete(callback);
            },
            onExitPlanModeDismiss: (callback: (requestId: string) => void) => {
                dismissCallbacks.add(callback);
            },
            offExitPlanModeDismiss: (callback: (requestId: string) => void) => {
                dismissCallbacks.delete(callback);
            },
            respondExitPlanMode,
            getPendingRequest: async () => null
        };
    });

    afterEach(() => {
        jest.useRealTimers();
        document.body.innerHTML = '';
    });

    function mount(id: string, taskId?: string): any {
        const el = document.createElement('exit-plan-mode-prompt');
        el.id = id;
        if (taskId) el.setAttribute('data-task-id', taskId);
        document.body.appendChild(el);
        return el;
    }

    function dispatch(requestId: string, data: ExitPlanModeRequestData): void {
        for (const callback of [...requestCallbacks]) callback(requestId, data);
    }

    test('keeps the current response button and its request when switching language', () => {
        const listeners = new Set<(setting: { locale: string }) => void>();
        const change = (locale: string) => listeners.forEach((listener) => listener({ locale }));
        const previous = window.settingAPI;
        Object.defineProperty(window, 'settingAPI', {
            configurable: true,
            writable: true,
            value: {
                onSettingChanged: (listener: (setting: { locale: string }) => void) => {
                    listeners.add(listener);
                    return () => listeners.delete(listener);
                }
            }
        });
        try {
            const prompt = document.createElement('exit-plan-mode-prompt');
            prompt.id = 'task-parent-exit-plan';
            document.body.appendChild(prompt);
            for (const callback of requestCallbacks)
                callback('switch-plan', { planContent: '# Review', planFilePath: '/tmp/plan.md' });
            const button = prompt.querySelector<HTMLButtonElement>('#exit-plan-btn-standard')!;
            change('zh-CN');
            const label = button.textContent;
            change('en-US');
            expect(prompt.querySelector('#exit-plan-btn-standard')).toBe(button);
            expect(button.textContent).not.toEqual(label);
            button.click();
            expect(respondExitPlanMode).toHaveBeenCalledWith('switch-plan', { action: 'execute-standard' });
        } finally {
            window.settingAPI = previous;
        }
    });

    const packDirectory = new URL('../../../../resources/plugins/language-packs/locales/', import.meta.url);
    test.each(readdirSync(packDirectory).filter((file) => file.endsWith('.json')))(
        'applies %s when the language pack arrives while a plan is awaiting approval',
        (file) => {
            const locale = file.slice(0, -5);
            const entries = JSON.parse(readFileSync(new URL(file, packDirectory), 'utf8'));
            let snapshot: RendererLocalePackSnapshot = { availableLocales: [], incrementsByTag: {}, fallbackByTag: {} };
            let packChanged: (() => void) | undefined;
            let changeSetting: ((setting: { locale: string }) => void) | undefined;
            const previousSettings = window.settingAPI;
            const previousLocale = window.localeAPI;
            Object.assign(window, {
                settingAPI: {
                    onSettingChanged(callback: typeof changeSetting) {
                        changeSetting = callback;
                        return () => {
                            changeSetting = undefined;
                        };
                    }
                },
                localeAPI: {
                    getLocalePacks: () => snapshot,
                    onLocalePacksChanged(callback: () => void) {
                        packChanged = callback;
                        return () => {
                            packChanged = undefined;
                        };
                    }
                }
            });
            try {
                const prompt: HTMLElement = mount('task-parent-exit-plan');
                dispatch('review', { planContent: '# Review', planFilePath: '/tmp/plan.md' });
                const approve = prompt.querySelector<HTMLButtonElement>('#exit-plan-btn-standard')!;
                changeSetting!({ locale });
                snapshot = { availableLocales: [locale], incrementsByTag: { [locale]: entries }, fallbackByTag: {} };
                packChanged?.();
                const labels = prompt.querySelectorAll<HTMLElement>('[data-prompt-label]');
                expect(labels.length).toBe(6);
                for (const label of labels) {
                    const expected = entries[label.dataset.promptLabel!];
                    expect(expected).toBeTruthy();
                    expect(label.textContent).toBe(expected);
                }
                expect(prompt.querySelector('#exit-plan-btn-standard')).toBe(approve);
                approve.click();
                expect(respondExitPlanMode).toHaveBeenCalledWith('review', { action: 'execute-standard' });
            } finally {
                window.settingAPI = previousSettings;
                window.localeAPI = previousLocale;
            }
        }
    );

    test('standard mode button responds with execute-standard action', () => {
        const prompt = mount('task-parent-exit-plan');
        dispatch('plan-1', { planContent: '# 计划', planFilePath: '/tmp/plan.md' });
        prompt.querySelector<HTMLButtonElement>('#exit-plan-btn-standard')!.click();
        expect(respondExitPlanMode).toHaveBeenCalledWith('plan-1', { action: 'execute-standard' });
    });

    test('renders theme tokens instead of light-only palette classes so dark mode adapts', () => {
        const prompt = mount('task-parent-exit-plan');
        dispatch('plan-1', { planContent: '# 计划', planFilePath: '/tmp/plan.md' });
        const html = prompt.innerHTML;
        // 深浅色自适应依赖 html[data-theme] 切换的语义 token（theme.css）；
        // 硬编码 Tailwind 浅色类在深色模式下无法跟随主题，禁止回归。
        const palette = /(?:bg|text|border|ring|from)-(?:gray|slate|blue|amber|emerald|red|purple|green)-\d/;
        expect(palette.test(html)).toBe(false);
        expect(html).not.toContain('bg-white');
        expect(html).not.toContain('to-white');
        expect(html).toContain('var(--chat-');
        expect(html).toContain('var(--od-');
        // 面板底色/描边走 panel 渐变 token（浅色恢复 amber-50 渐变原观感，深色为低透明度渐变）
        expect(html).toContain('var(--panel-amber-bg)');
        expect(html).toContain('var(--panel-amber-border)');
        expect(html).toContain('var(--panel-amber-divider)');
    });

    test.each([
        ['renamed', 'task-A'],
        ['task-task-B-exit-plan', 'task-A'],
        ['task-task-A-exit-plan', undefined]
    ])('归属属性优先并兼容旧 id (%s)', (id, taskId) => {
        const getPending = jest.fn(async () => null);
        window.exitPlanModeAPI!.getPendingRequest = getPending;
        const el = mount(id!, taskId);
        dispatch('req-A', { taskId: 'task-A', planContent: 'A', planFilePath: '/A.md' });
        expect(getPending.mock.calls).toEqual([['task-A']]);
        expect(el.querySelector('#exit-plan-panel')).not.toBeNull();
    });

    test('A/B 隔离且同请求多个实例同步关闭，其他请求不受影响', () => {
        jest.useFakeTimers();
        // 两个 A 实例模拟两个窗口，均通过组件 id 识别所属任务。
        const instances = [mount('task-task-A-exit-plan'), mount('task-task-A-exit-plan')];
        const waiting = instances.map((el) => jest.spyOn(el, '_notifyWaitingState'));
        const other = mount('task-task-B-exit-plan');
        const otherWaiting = jest.spyOn(other, '_notifyWaitingState');
        dispatch('req-A', { planContent: 'A', planFilePath: '/p/A.md', taskId: 'task-A' });
        for (const el of instances) expect(el.querySelector('#exit-plan-panel')).not.toBeNull();
        for (const notify of waiting) expect(notify).toHaveBeenCalledWith(true);
        expect(other.querySelector('#exit-plan-panel')).toBeNull();
        expect(otherWaiting).not.toHaveBeenCalled();
        dispatch('req-B', { planContent: 'B', planFilePath: '/p/B.md', taskId: 'task-B' });
        for (const el of instances) expect(el._requestId).toBe('req-A');
        instances[0].querySelector<HTMLButtonElement>('#exit-plan-btn-standard')!.click();
        expect(respondExitPlanMode).toHaveBeenCalledWith('req-A', { action: 'execute-standard' });
        for (const callback of [...dismissCallbacks]) callback('req-A');
        jest.advanceTimersByTime(200);
        for (const el of instances) expect(el.querySelector('#exit-plan-panel')).toBeNull();
        for (const notify of waiting) expect(notify).toHaveBeenLastCalledWith(false);
        expect(other.querySelector('#exit-plan-panel')).not.toBeNull();
        expect(other._requestId).toBe('req-B');
        expect(otherWaiting).toHaveBeenCalledTimes(1);
        expect(otherWaiting).toHaveBeenLastCalledWith(true);
    });

    test('结算后 200ms 正常清空；清空窗口内新请求接管面板不被旧 hide 回调清掉', () => {
        jest.useFakeTimers();
        const el = mount('task-task-A-exit-plan');
        dispatch('req-1', { planContent: 'p1', planFilePath: '/p/plan-1.md', taskId: 'task-A' });
        el.querySelector<HTMLButtonElement>('#exit-plan-btn-standard')!.click();
        for (const callback of [...dismissCallbacks]) callback('req-1');
        jest.advanceTimersByTime(200);
        expect((el as any)._visible).toBe(false);
        expect(el.querySelector('#exit-plan-panel')).toBeNull();

        dispatch('req-2', { planContent: 'p2', planFilePath: '/p/plan-2.md', taskId: 'task-A' });
        el.querySelector<HTMLButtonElement>('#exit-plan-btn-edit')!.click();
        for (const callback of [...dismissCallbacks]) callback('req-2');
        dispatch('req-3', { planContent: 'p3', planFilePath: '/p/plan-3.md', taskId: 'task-A' });
        jest.advanceTimersByTime(200);
        expect((el as any)._visible).toBe(true);
        expect((el as any)._requestId).toBe('req-3');
        expect(el.innerHTML).toContain('/p/plan-3.md');
    });
});
