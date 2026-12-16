import { describe, expect, jest, test, beforeAll, beforeEach, afterEach } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { FileResourcePath } from '../../../main/aikernel/security/permission.js';
import { notifyRendererSettingChanged } from '../../../renderer/locale.js';

type PermissionRequestData = {
    requests: { resourceType: string; action: string; resourcePath: string }[];
    toolName: string;
    prefixOptions: { label: string; pattern: string }[];
    timeoutSec?: number;
    expiresAt?: number;
    taskId?: string;
    input?: Record<string, unknown> | null;
};

type PermissionRequestCallback = (requestId: string, data: PermissionRequestData) => void;
type PermissionDismissCallback = (requestId: string) => void;

function buildRequest(taskId: string, resourcePath: string): PermissionRequestData {
    return {
        requests: [{ resourceType: 'file', action: 'read', resourcePath }],
        toolName: 'readFile',
        prefixOptions: [{ label: resourcePath, pattern: resourcePath }],
        timeoutSec: 300,
        taskId
    };
}

describe('permission-prompt component', () => {
    const requestCallbacks = new Set<PermissionRequestCallback>();
    const dismissCallbacks = new Set<PermissionDismissCallback>();
    let respondPermission: jest.Mock;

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

        await import('../../../renderer/components/permissionPrompt');
    });

    beforeEach(() => {
        jest.useFakeTimers();
        notifyRendererSettingChanged({ locale: 'zh-CN' });
        requestCallbacks.clear();
        dismissCallbacks.clear();
        respondPermission = jest.fn();
        document.body.innerHTML = '';
        window.permissionAPI = {
            onPermissionRequest: (callback: PermissionRequestCallback) => {
                requestCallbacks.add(callback);
            },
            offPermissionRequest: (callback: PermissionRequestCallback) => {
                requestCallbacks.delete(callback);
            },
            onPermissionDismiss: (callback: PermissionDismissCallback) => {
                dismissCallbacks.add(callback);
            },
            offPermissionDismiss: (callback: PermissionDismissCallback) => {
                dismissCallbacks.delete(callback);
            },
            respondPermission
        };
    });

    afterEach(() => {
        document.body.innerHTML = '';
        jest.useRealTimers();
    });

    test.each(['de-DE', 'es-419', 'fr-FR', 'id-ID', 'ja-JP', 'ko-KR', 'pt-BR', 'ru-RU', 'tr-TR'])(
        'updates a pending permission in place when switching to %s',
        (locale) => {
            const listeners = new Set<(setting: { locale: string }) => void>();
            (window as any).settingAPI = {
                onSettingChanged: (callback: (setting: { locale: string }) => void) => {
                    listeners.add(callback);
                    return () => listeners.delete(callback);
                }
            };
            const pack = JSON.parse(readFileSync(`resources/plugins/language-packs/locales/${locale}.json`, 'utf8'));
            (window as any).localeAPI = {
                getLocalePacks: () => ({
                    availableLocales: [locale, 'en-US', 'zh-CN'],
                    incrementsByTag: { [locale]: pack },
                    fallbackByTag: {}
                })
            };
            try {
                notifyRendererSettingChanged({ locale: 'en-US' });
                const prompt = document.createElement('permission-prompt');
                prompt.setAttribute('data-task-id', 'task-parent');
                document.body.appendChild(prompt);
                const data = {
                    ...buildRequest('task-parent', '/docs/说明.md'),
                    toolDisplayNameKey: 'filemgr.readFile.name'
                };
                for (const callback of requestCallbacks) callback('live', data);
                const button = prompt.querySelector<HTMLButtonElement>('[data-action="prefix"]')!;
                expect(prompt.textContent).toContain('Read File');
                expect(button.textContent).toContain('Always allow');
                jest.advanceTimersByTime(1000);
                expect(prompt.querySelector('#permission-countdown')?.textContent).toBe('Auto-deny in 299s');
                for (const listener of listeners) listener({ locale });
                expect(prompt.textContent).toContain(pack['filemgr.readFile.name']);
                expect(prompt.querySelector('#permission-countdown')?.textContent).toBe(
                    pack['permission.prompt.countdown'].replace('${seconds}', '299')
                );
                expect(button.textContent).toContain(
                    pack['permission.prompt.always'].replace('${action}', pack['permission.action.read'])
                );
                expect(prompt.querySelector('[data-action="prefix"]')).toBe(button);
                button.click();
                expect(respondPermission).toHaveBeenCalledWith('live', {
                    decision: 'allow',
                    rememberScope: 'prefix',
                    selectedPrefixPattern: '/docs/说明.md'
                });
            } finally {
                delete (window as any).settingAPI;
                delete (window as any).localeAPI;
            }
        }
    );

    test.each([
        ['D:/应用快照/需求SEG评审/动作说明.txt', '动作说明.txt'],
        ['D:\\应用快照\\需求SEG评审\\动作说明.txt', '动作说明.txt'],
        ['D:/应用快照/需求SEG评审/review notes.txt', 'review notes.txt'],
        ['D:/应用快照/需求SEG评审/report#1.txt', 'report#1.txt'],
        ['D:/应用快照/需求SEG评审/%E5%8A%A8.txt', '%E5%8A%A8.txt'],
        ['D:/应用快照/需求SEG评审/100%.txt', '100%.txt'],
        ['D:/应用快照/需求SEG评审/研发&说明.txt', '研发&说明.txt'],
        ['D:/应用快照/需求SEG评审/', '需求SEG评审/'],
        ['\\\\server\\共享\\动作说明.txt', '动作说明.txt'],
        ['/应用快照/需求SEG评审/动作说明.txt', '动作说明.txt']
    ])('shows literal file short names and preserves permission patterns for %s', (resourcePath, shortName) => {
        const prompt = document.createElement('permission-prompt');
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);

        const data = buildRequest('task-parent', resourcePath);
        data.prefixOptions = new FileResourcePath(resourcePath.replace(/\\/g, '/')).getPrefixes();
        for (const callback of requestCallbacks) {
            callback('perm-path', data);
        }

        const buttonText = (button: Element | null) => button?.textContent?.replace(/\s+/g, ' ').trim();
        expect(buttonText(prompt.querySelector('[data-action="allow"]'))).toBe(`允许读取 ${shortName}`);
        const prefixButtons = prompt.querySelectorAll<HTMLButtonElement>('[data-action="prefix"]');
        expect(buttonText(prefixButtons[0])).toBe(`始终允许读取 ${shortName}`);
        expect(buttonText(prefixButtons[1])).toBe(`始终允许读取 ${data.prefixOptions[1].label}`);
        expect(prefixButtons[0].dataset.pattern).toBe(data.prefixOptions[0].pattern);
        expect(prefixButtons[1].dataset.pattern).toBe(data.prefixOptions[1].pattern);

        prefixButtons[0].click();
        expect(respondPermission).toHaveBeenCalledWith('perm-path', {
            decision: 'allow',
            rememberScope: 'prefix',
            selectedPrefixPattern: data.prefixOptions[0].pattern
        });
    });

    test.each([
        ['https://example.com/api/report.json?download=1#result', 'report.json'],
        ['https://example.com', 'example.com']
    ])('preserves network URL short names for %s', (resourcePath, shortName) => {
        const prompt = document.createElement('permission-prompt');
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);

        const data = buildRequest('task-parent', resourcePath);
        data.requests[0].resourceType = 'network';
        data.requests[0].action = 'access';
        for (const callback of requestCallbacks) {
            callback('perm-url', data);
        }

        const text = prompt.querySelector('[data-action="allow"]')?.textContent?.replace(/\s+/g, ' ').trim();
        expect(text).toBe(`允许访问 ${shortName}`);
    });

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
            const prompt = document.createElement('permission-prompt');
            prompt.setAttribute('data-task-id', 'task-parent');
            document.body.appendChild(prompt);
            for (const callback of requestCallbacks)
                callback('switch-perm', buildRequest('task-parent', '/tmp/local-note.txt'));
            const button = prompt.querySelector<HTMLButtonElement>('[data-action="allow"]')!;
            change('zh-CN');
            const label = button.textContent;
            change('en-US');
            expect(prompt.querySelector('[data-action="allow"]')).toBe(button);
            expect(button.textContent).not.toEqual(label);
            button.click();
            expect(respondPermission).toHaveBeenCalledWith('switch-perm', { decision: 'allow', rememberScope: 'none' });
        } finally {
            window.settingAPI = previous;
        }
    });

    test('does not let a previous hide animation clear the next queued request', () => {
        const prompt = document.createElement('permission-prompt') as HTMLElement & {
            connectedCallback?: () => void;
            _visible?: boolean;
            _requestId?: string | null;
            _data?: PermissionRequestData | null;
        };
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);
        if (requestCallbacks.size === 0) {
            prompt.connectedCallback?.();
        }

        for (const callback of requestCallbacks) {
            callback('perm-1', buildRequest('task-parent', '/etc/master.passwd'));
        }
        expect(prompt._requestId).toBe('perm-1');

        prompt.querySelector<HTMLButtonElement>('[data-action="allow"]')?.click();
        expect(respondPermission).toHaveBeenCalledWith('perm-1', { decision: 'allow', rememberScope: 'none' });

        for (const callback of requestCallbacks) {
            callback('perm-2', buildRequest('task-parent', '/var/log/system.log'));
        }
        expect(prompt._requestId).toBe('perm-2');
        expect(prompt._data?.requests[0].resourcePath).toBe('/var/log/system.log');

        jest.advanceTimersByTime(200);

        expect(prompt._visible).toBe(true);
        expect(prompt._requestId).toBe('perm-2');
        expect(prompt._data?.requests[0].resourcePath).toBe('/var/log/system.log');
        expect(prompt.textContent).toContain('/var/log/system.log');
    });

    test('denies an older visible request before showing a different request', () => {
        const prompt = document.createElement('permission-prompt') as HTMLElement & {
            connectedCallback?: () => void;
            _requestId?: string | null;
            _data?: PermissionRequestData | null;
        };
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);
        if (requestCallbacks.size === 0) {
            prompt.connectedCallback?.();
        }

        for (const callback of requestCallbacks) {
            callback('perm-1', buildRequest('task-parent', '/tmp/first.txt'));
        }
        for (const callback of requestCallbacks) {
            callback('perm-2', buildRequest('task-parent', '/tmp/second.txt'));
        }

        expect(respondPermission).toHaveBeenCalledWith('perm-1', { decision: 'deny', rememberScope: 'none' });
        expect(prompt._requestId).toBe('perm-2');
        expect(prompt._data?.requests[0].resourcePath).toBe('/tmp/second.txt');
    });

    test('clears the countdown timer when disconnected', () => {
        const prompt = document.createElement('permission-prompt') as HTMLElement & {
            connectedCallback?: () => void;
            disconnectedCallback?: () => void;
            _countdownTimer?: ReturnType<typeof setInterval> | null;
        };
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);
        if (requestCallbacks.size === 0) {
            prompt.connectedCallback?.();
        }

        for (const callback of requestCallbacks) {
            callback('perm-1', buildRequest('task-parent', '/tmp/first.txt'));
        }

        expect(prompt._countdownTimer).not.toBeNull();
        prompt.remove();
        prompt.disconnectedCallback?.();

        expect(prompt._countdownTimer).toBeNull();
    });

    test('sends a deny response when the countdown expires', () => {
        const prompt = document.createElement('permission-prompt') as HTMLElement & {
            connectedCallback?: () => void;
        };
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);
        if (requestCallbacks.size === 0) {
            prompt.connectedCallback?.();
        }

        for (const callback of requestCallbacks) {
            callback('perm-1', { ...buildRequest('task-parent', '/tmp/first.txt'), timeoutSec: 1 });
        }

        jest.advanceTimersByTime(1000);

        expect(respondPermission).toHaveBeenCalledWith('perm-1', {
            decision: 'deny',
            rememberScope: 'none',
            denyReason: 'timeout'
        });
    });

    test('does not deny early when a refresh arrives just before a countdown tick', () => {
        const prompt = document.createElement('permission-prompt');
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);
        const expiresAt = Date.now() + 2950;
        const request = { ...buildRequest('task-parent', '/tmp/first.txt'), timeoutSec: 3, expiresAt };
        for (const callback of requestCallbacks) callback('perm-1', request);

        jest.advanceTimersByTime(1980);
        for (const callback of requestCallbacks) callback('perm-1', { ...request, timeoutSec: 1 });
        jest.advanceTimersByTime(969);
        expect(respondPermission).not.toHaveBeenCalled();

        jest.advanceTimersByTime(1);
        expect(respondPermission).toHaveBeenCalledWith('perm-1', {
            decision: 'deny',
            rememberScope: 'none',
            denyReason: 'timeout'
        });
    });

    test('does not send duplicate responses during the hide animation window', () => {
        const prompt = document.createElement('permission-prompt') as HTMLElement & {
            connectedCallback?: () => void;
        };
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);
        if (requestCallbacks.size === 0) {
            prompt.connectedCallback?.();
        }

        for (const callback of requestCallbacks) {
            callback('perm-1', buildRequest('task-parent', '/tmp/first.txt'));
        }

        const allowButton = prompt.querySelector<HTMLButtonElement>('[data-action="allow"]');
        allowButton?.click();
        allowButton?.click();

        expect(respondPermission).toHaveBeenCalledTimes(1);
    });

    test('dispatches waiting=false event when destroyed while visible', () => {
        const dispatched: { taskId: string; waiting: boolean }[] = [];
        const originalDispatch = document.dispatchEvent.bind(document);
        jest.spyOn(document, 'dispatchEvent').mockImplementation((event: Event) => {
            if (event.type === 'task-waiting-state') {
                const detail = (event as CustomEvent).detail;
                dispatched.push({ taskId: detail.taskId, waiting: detail.waiting });
            }
            return originalDispatch(event);
        });

        const prompt = document.createElement('permission-prompt') as HTMLElement & {
            connectedCallback?: () => void;
            disconnectedCallback?: () => void;
            _visible?: boolean;
        };
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);
        if (requestCallbacks.size === 0) {
            prompt.connectedCallback?.();
        }

        for (const callback of requestCallbacks) {
            callback('perm-1', buildRequest('task-parent', '/tmp/first.txt'));
        }
        // 显示中销毁：应 dispatch waiting=false 兜底清理浮窗标记
        expect(dispatched).toEqual([{ taskId: 'task-parent', waiting: true }]);

        prompt.remove();

        const lastEvent = dispatched[dispatched.length - 1];
        expect(lastEvent).toEqual({ taskId: 'task-parent', waiting: false });
    });

    test('renders the executed command from context input for sandbox prompts', () => {
        // 沙箱弹窗（executeBash 等）：弹窗需展示被执行的命令，用户才能判断
        // "哪个工具在执行什么命令"触发了这次权限请求
        const prompt = document.createElement('permission-prompt');
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);

        const data = buildRequest('task-parent', '/proc/474177/oom_score_adj');
        data.requests[0].action = 'write';
        data.toolName = 'executeBash';
        data.input = { command: 'npm run build' };
        for (const callback of requestCallbacks) {
            callback('perm-cmd', data);
        }

        const spans = prompt.querySelectorAll('span[title]');
        const commandSpan = Array.from(spans).find((span) => span.getAttribute('title') === 'npm run build');
        expect(commandSpan).toBeDefined();
        expect(commandSpan?.textContent).toBe('npm run build');
    });

    test('collapses multi-line commands and truncates overly long ones', () => {
        const prompt = document.createElement('permission-prompt');
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);

        const longCommand = `echo start && ${'x'.repeat(300)} && echo end`;
        const data = buildRequest('task-parent', '/tmp/first.txt');
        data.input = { command: `line1\nline2 && ${longCommand}` };
        for (const callback of requestCallbacks) {
            callback('perm-long', data);
        }

        const spans = prompt.querySelectorAll('span[title]');
        const commandSpan = Array.from(spans).find((span) =>
            (span.getAttribute('title') ?? '').startsWith('line1 line2 && echo start')
        );
        expect(commandSpan).toBeDefined();
        const title = commandSpan!.getAttribute('title') ?? '';
        // title 为折叠后的完整命令（300+ 字符不截断 title）
        expect(title).toContain('&& echo end');
        // 展示文本截断到 240 字符以内并以省略号结尾
        const text = commandSpan!.textContent ?? '';
        expect(text.length).toBeLessThanOrEqual(240);
        expect(text.endsWith('…')).toBe(true);
    });

    test('omits the command row when no input command is provided', () => {
        const prompt = document.createElement('permission-prompt');
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);

        const data = buildRequest('task-parent', '/tmp/first.txt');
        for (const callback of requestCallbacks) {
            callback('plain', data);
        }

        // 非沙箱来源（readFile 等）payload 无 input：不渲染命令行
        expect(prompt.innerHTML).not.toContain('fa-terminal');
    });

    test('renders theme tokens instead of light-only palette classes so dark mode adapts', () => {
        const prompt = document.createElement('permission-prompt') as HTMLElement & {
            connectedCallback?: () => void;
        };
        prompt.setAttribute('data-task-id', 'task-parent');
        document.body.appendChild(prompt);
        if (requestCallbacks.size === 0) {
            prompt.connectedCallback?.();
        }

        for (const callback of requestCallbacks) {
            callback('perm-1', buildRequest('task-parent', '/tmp/first.txt'));
        }

        const html = prompt.innerHTML;
        // 深浅色自适应依赖 html[data-theme] 切换的语义 token（theme.css）；
        // 这些硬编码浅色类在深色模式下无法跟随主题，禁止回归。
        const lightOnlyPalette = [
            'bg-white',
            'bg-gray-',
            'text-gray-',
            'border-gray-',
            'amber-50',
            'amber-100',
            'amber-200',
            'emerald-',
            'blue-50',
            'blue-100',
            'blue-200',
            'blue-500',
            'blue-700',
            'red-50',
            'red-100',
            'red-200',
            'purple-50',
            'purple-600',
            'to-white'
        ];
        for (const palette of lightOnlyPalette) {
            expect(html).not.toContain(palette);
        }
        expect(html).toContain('var(--chat-');
        expect(html).toContain('var(--od-');
        // 面板底色/描边走 panel 渐变 token（浅色恢复 amber-50 渐变原观感，深色为低透明度渐变）
        expect(html).toContain('var(--panel-amber-bg)');
        expect(html).toContain('var(--panel-amber-border)');
        expect(html).toContain('var(--panel-amber-divider)');
    });
});
