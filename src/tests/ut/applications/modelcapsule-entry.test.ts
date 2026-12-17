import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

/**
 * 本地模型管理入口（modelcapsule-entry-widget）：
 * 挂载时初始服务状态为 idle 会先渲染状态占位块（替换掉 .mc-grid），随后拿到 ready 状态
 * 时必须重建网格并渲染模型卡片，不能永远停留在“本地模型服务尚未启动”。
 */

const showConfirmModal = jest.fn(async () => true);

describe('modelcapsule entry widget', () => {
    let callMainWorld: jest.Mock;

    async function flush(): Promise<void> {
        for (let i = 0; i < 5; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
    }

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            Element: window.Element,
            Event: window.Event,
            CustomEvent: window.CustomEvent,
            customElements: window.customElements,
            localStorage: {
                getItem: () => null,
                setItem: () => undefined,
                removeItem: () => undefined
            },
            requestAnimationFrame: (callback: FrameRequestCallback) => {
                callback(0);
                return 0;
            },
            cancelAnimationFrame: () => undefined
        });
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            writable: true,
            value: { language: 'zh-CN', languages: ['zh-CN'] }
        });
        (window.Element.prototype as any).closest ??= function (this: Element, selector: string) {
            return (this as any).parentElement?.closest?.(selector) ?? null;
        };

        callMainWorld = jest.fn(async (method: string) => {
            if (method === 'getServiceState') {
                return { status: 'ready', port: 18765, binaryPath: '/tmp/modelcapsule/capsule' };
            }
            if (method === 'getApiInfo') {
                return { baseUrl: 'http://127.0.0.1:18765/v1', apiKey: 'sk-1234' };
            }
            if (method === 'listModels') {
                return {
                    models: [
                        {
                            id: 'qwen3.5-0.8b',
                            name: 'Qwen3.5-0.8B',
                            type: 'chat',
                            description: '支持图文问答',
                            installed: true,
                            installedState: 'idle',
                            modelType: 'chat',
                            modelAlias: 'modelcapsule/qwen3.5-0.8b',
                            isDefault: true
                        }
                    ],
                    warnings: []
                };
            }
            if (method === 'startService') {
                return { status: 'ready', port: 18765 };
            }
            return null;
        });
        (window as any).applicationAPI = {
            callMainWorld,
            subscribe: async () => () => undefined
        };
        (window as any).settingAPI = {
            loadSettingObject: async () => ({ locale: 'zh-CN' }),
            onSettingChanged: () => () => undefined
        };

        jest.unstable_mockModule('../../../renderer/components/confirmModal.js', () => ({ showConfirmModal }));
        await import('../../../main/applications/modelcapsule/renderer/entry.js');
    });

    afterAll(() => {
        delete (window as any).applicationAPI;
        delete (window as any).settingAPI;
    });

    beforeEach(() => {
        document.body.innerHTML = '';
        showConfirmModal.mockClear();
        callMainWorld.mockClear();
    });

    test('服务就绪后渲染模型卡片而不是停留在未启动占位', async () => {
        const host = document.createElement('modelcapsule-entry-widget') as HTMLElement;
        document.body.appendChild(host);
        await flush();

        const cards = host.querySelectorAll('.mc-card');
        expect(cards).toHaveLength(1);
        expect(host.querySelector('.mc-card-title')?.textContent).toBe('Qwen3.5-0.8B');
        expect(host.querySelector('.mc-state')).toBeNull();
        expect(host.textContent).not.toContain('尚未启动');
        expect(host.querySelector('.mc-badge-default')?.textContent).toContain('默认模型');

        const connection = host.querySelector('.mc-connection');
        expect(connection?.hasAttribute('hidden')).toBe(false);
        expect(connection?.textContent).toContain('http://127.0.0.1:18765/v1');
        expect(connection?.textContent).toContain('sk-1234');
    });
});
