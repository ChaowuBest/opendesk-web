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
                            size: 512 * 1024 * 1024,
                            weightBytes: 950 * 1024 * 1024,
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

        jest.unstable_mockModule('../../../renderer/components/confirmModal.js', () => ({
            showConfirmModal,
            bindOverlayDismiss: jest.fn(),
            renderIcon: jest.fn(() => ''),
            showInfoModal: jest.fn(),
            escapeModalText: (text: string) => text
        }));
        // skill-detail-card 依赖真实 Shadow DOM，测试里用轻量替身承载 model 数据即可
        jest.unstable_mockModule('../../../renderer/components/skills/skill-detail-card.ts', () => {
            class SkillDetailCardMock extends window.HTMLElement {
                model: unknown;
            }
            if (!window.customElements.get('skill-detail-card')) {
                window.customElements.define('skill-detail-card', SkillDetailCardMock);
            }
            return {
                getSkillPastel: () => ({ bg: '#EBF3FE', text: '#5B8DEF' })
            };
        });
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
        // 大小按权重 + 胶囊整体展示，不再分两块
        const cardText = host.querySelector('.mc-card')?.textContent || '';
        expect(host.querySelector('.mc-badge-size')?.textContent).toBe('1.43 GB');
        expect(cardText).not.toContain('权重');

        const connection = host.querySelector('.mc-connection');
        expect(connection?.hasAttribute('hidden')).toBe(false);
        expect(connection?.textContent).toContain('http://127.0.0.1:18765/v1');
        expect(connection?.textContent).toContain('sk-1234');
    });

    test('顶部总开关可关闭服务并显示 toast，重新开启后恢复模型列表', async () => {
        let enabled = true;
        const originalImpl = callMainWorld.getMockImplementation();
        callMainWorld.mockImplementation(async (method: string, arg?: unknown) => {
            if (method === 'getServiceEnabled') return enabled;
            if (method === 'setServiceEnabled') {
                enabled = arg === true;
                return {
                    enabled,
                    state: enabled
                        ? { status: 'ready', port: 18765, binaryPath: '/tmp/modelcapsule/capsule' }
                        : { status: 'idle', port: 0, binaryPath: '' }
                };
            }
            if (method === 'getServiceState') {
                return enabled
                    ? { status: 'ready', port: 18765, binaryPath: '/tmp/modelcapsule/capsule' }
                    : { status: 'idle', port: 0, binaryPath: '' };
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
                            installedState: 'idle'
                        }
                    ],
                    warnings: []
                };
            }
            if (method === 'getApiInfo') {
                return { baseUrl: 'http://127.0.0.1:18765/v1', apiKey: 'sk-1234' };
            }
            return null;
        });
        try {
            const host = document.createElement('modelcapsule-entry-widget') as HTMLElement;
            document.body.appendChild(host);
            await flush();

            const input = host.querySelector('.mc-switch-input') as HTMLInputElement;
            expect(input).toBeTruthy();
            expect(input.checked).toBe(true);
            expect(host.querySelectorAll('.mc-card')).toHaveLength(1);

            input.checked = false;
            input.dispatchEvent(new Event('change'));
            await flush();
            expect(callMainWorld).toHaveBeenCalledWith('setServiceEnabled', false);
            expect(host.querySelector('.mc-toast')?.classList.contains('visible')).toBe(true);
            expect(host.querySelector('.mc-toast')?.textContent).toBe('本地模型服务已关闭');
            expect(host.querySelector('.mc-scroll')?.textContent).toContain('本地模型服务已关闭');
            expect(host.querySelector('.mc-summary')?.textContent).toBe('本地模型服务已关闭');
            expect(host.querySelector('.mc-connection')?.hasAttribute('hidden')).toBe(true);

            input.checked = true;
            input.dispatchEvent(new Event('change'));
            await flush();
            expect(callMainWorld).toHaveBeenCalledWith('setServiceEnabled', true);
            expect(host.querySelector('.mc-toast')?.textContent).toBe('本地模型服务已开启');
            expect(host.querySelectorAll('.mc-card')).toHaveLength(1);
            host.remove();
        } finally {
            if (originalImpl) callMainWorld.mockImplementation(originalImpl);
        }
    });

    test('顶部分类 tab 默认全部模型并按类型过滤', async () => {
        const originalImpl = callMainWorld.getMockImplementation();
        callMainWorld.mockImplementation(async (method: string, ...args: unknown[]) => {
            if (method === 'getServiceEnabled') return true;
            if (method === 'getServiceState' || method === 'startService') {
                return { status: 'ready', port: 18765, binaryPath: '/tmp/modelcapsule/capsule' };
            }
            if (method === 'getApiInfo') {
                return { baseUrl: 'http://127.0.0.1:18765/v1', apiKey: 'sk-1234' };
            }
            if (method === 'getServiceStats') return null;
            if (method === 'listModels') {
                return {
                    models: [
                        {
                            id: 'qwen3.5-0.8b',
                            name: 'Qwen3.5-0.8B',
                            type: 'chat',
                            installed: true,
                            installedState: 'idle'
                        },
                        { id: 'bge-m3', name: 'BGE-M3', type: 'embedding', installed: true, installedState: 'idle' },
                        {
                            id: 'qwen3-reranker-0.6b',
                            name: 'Reranker',
                            type: 'rerank',
                            installed: true,
                            installedState: 'idle'
                        }
                    ],
                    warnings: []
                };
            }
            return originalImpl ? originalImpl(method, ...args) : null;
        });
        try {
            const host = document.createElement('modelcapsule-entry-widget') as HTMLElement;
            document.body.appendChild(host);
            await flush();

            const tabs = Array.from(host.querySelectorAll('.mc-seg-item'));
            expect(tabs.length).toBeGreaterThanOrEqual(4);
            expect(tabs[0].textContent).toContain('全部模型');
            expect(tabs[0].classList.contains('active')).toBe(true);

            const embedTab = host.querySelector('.mc-seg-item[data-mc-tab="embedding"]') as HTMLElement | null;
            expect(embedTab?.textContent).toContain('嵌入模型');
            embedTab!.click();
            await flush();
            let ids = Array.from(host.querySelectorAll('.mc-card .mc-card-id')).map((el) => el.textContent);
            expect(ids).toEqual(['bge-m3']);

            const allTab = host.querySelector('.mc-seg-item[data-mc-tab="all"]') as HTMLElement | null;
            allTab!.click();
            await flush();
            ids = Array.from(host.querySelectorAll('.mc-card .mc-card-id')).map((el) => el.textContent);
            expect(ids).toHaveLength(3);
            host.remove();
        } finally {
            if (originalImpl) callMainWorld.mockImplementation(originalImpl);
        }
    });

    test('底部状态卡片展示服务用量与请求曲线，开关位于刷新按钮左侧', async () => {
        const originalImpl = callMainWorld.getMockImplementation();
        callMainWorld.mockImplementation(async (method: string, ...args: unknown[]) => {
            if (method === 'getServiceEnabled') return true;
            if (method === 'getServiceState' || method === 'startService') {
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
                            installed: true,
                            installedState: 'idle'
                        }
                    ],
                    warnings: []
                };
            }
            if (method === 'getServiceStats') {
                return {
                    serviceEnabled: true,
                    status: 'ready',
                    uptimeSeconds: 3720,
                    requestsTotal: 12345,
                    failuresTotal: 0,
                    promptTokens: 1000,
                    completionTokens: 500,
                    totalTokens: 150,
                    prefillMs: 4000,
                    decodeMs: 1000,
                    timedRequests: 2,
                    timedPromptTokens: 1000,
                    timedCompletionTokens: 500,
                    runningModels: 1,
                    models: [],
                    hourly: [
                        { hourStart: 1767571200000, requests: 2 },
                        { hourStart: 1767574800000, requests: 3 }
                    ]
                };
            }
            if (method === 'resetServiceStats') return { reset: true };
            return originalImpl ? originalImpl(method, ...args) : null;
        });
        try {
            const host = document.createElement('modelcapsule-entry-widget') as HTMLElement;
            document.body.appendChild(host);
            await flush();

            const card = host.querySelector('[data-role="status-card"]');
            expect(card).toBeTruthy();
            expect(card?.textContent).toContain('模型服务状态');
            expect(card?.textContent).toContain('服务正常');
            expect(card?.textContent).toContain('1.2万');
            expect(card?.textContent).toContain('150');
            expect(card?.textContent).toContain('平均首 Token 时延 (ms)');
            expect(card?.textContent).toContain('平均 Prefill 速度 (tok/s)');
            expect(card?.textContent).toContain('平均 Decode 速度 (tok/s)');
            // 数值不再带单位，单位写在小标题里
            const metricValues = Array.from(card?.querySelectorAll('.mc-metric-value') || []).map(
                (el) => el.textContent
            );
            expect(metricValues).toContain('2,000');
            expect(metricValues).toContain('250');
            expect(metricValues).toContain('500');
            expect(metricValues.some((value) => /tok\/s|\bms\b/.test(value || ''))).toBe(false);
            expect(card?.querySelector('.mc-chart-svg')).toBeTruthy();
            expect(card?.querySelector('.mc-metric-value')).toBeTruthy();

            // 鼠标移到曲线上时显示该点位的小时与请求数
            const chartBody = card?.querySelector('.mc-chart-body') as HTMLElement;
            (chartBody as any).getBoundingClientRect = () => ({
                left: 0,
                top: 0,
                width: 200,
                height: 200,
                right: 200,
                bottom: 200
            });
            const moveEvent = new Event('pointermove');
            (moveEvent as any).clientX = 190;
            chartBody.dispatchEvent(moveEvent);
            const tip = card?.querySelector('.mc-chart-tip') as HTMLElement;
            expect(tip.hidden).toBe(false);
            expect(tip.textContent).toContain('3 次请求');
            expect(tip.textContent).toMatch(/\d{2}-\d{2} \d{2}:00/);
            // 最高点的点位太靠上，文字应翻到点位下方且横向不超出容器
            expect(tip.classList.contains('is-below')).toBe(true);
            expect(parseFloat(tip.style.top)).toBeGreaterThan(0);
            expect(parseFloat(tip.style.left)).toBeLessThanOrEqual(200);

            // 低点位有足够的纵向空间，文字回到点上方
            const lowEvent = new Event('pointermove');
            (lowEvent as any).clientX = 0;
            chartBody.dispatchEvent(lowEvent);
            expect(tip.classList.contains('is-below')).toBe(false);
            expect(tip.textContent).toContain('2 次请求');

            chartBody.dispatchEvent(new Event('pointerleave'));
            expect(tip.hidden).toBe(true);

            // 统计没变化时刷新不重建状态卡片 DOM
            const firstMetric = card?.querySelector('.mc-metric-value');
            await (host as any)._refreshStats();
            expect(card?.querySelector('.mc-metric-value')).toBe(firstMetric);

            // 页面隐藏时不发起统计请求
            const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
            try {
                callMainWorld.mockClear();
                await (host as any)._refreshStats();
                expect(callMainWorld).not.toHaveBeenCalledWith('getServiceStats');
            } finally {
                if (originalVisibility) {
                    Object.defineProperty(document, 'visibilityState', originalVisibility);
                } else {
                    delete (document as any).visibilityState;
                }
            }

            // 指标下方有重置统计数据按钮，点击调用主进程重置接口
            const resetBtn = card?.querySelector('.mc-reset-btn') as HTMLElement | null;
            expect(resetBtn?.textContent).toContain('重置统计数据');
            resetBtn!.click();
            await flush();
            expect(callMainWorld).toHaveBeenCalledWith('resetServiceStats');
            expect(host.querySelector('.mc-toast')?.classList.contains('visible')).toBe(true);
            expect(host.querySelector('.mc-toast')?.textContent).toBe('统计数据已重置');

            // 顶部开关应位于刷新按钮左侧
            const actions = host.querySelector('.mc-actions');
            const children = Array.from(actions?.children || []);
            const searchIndex = children.findIndex((el) => el.classList.contains('mc-search'));
            const switchIndex = children.findIndex((el) => el.classList.contains('mc-switch'));
            const refreshIndex = children.findIndex((el) => el.classList.contains('mc-refresh-btn'));
            expect(switchIndex).toBeGreaterThan(searchIndex);
            expect(switchIndex + 1).toBe(refreshIndex);
            host.remove();
        } finally {
            if (originalImpl) callMainWorld.mockImplementation(originalImpl);
        }
    });

    test('点击模型卡片打开详情弹窗，已安装模型附带专属状态卡片', async () => {
        const originalImpl = callMainWorld.getMockImplementation();
        callMainWorld.mockImplementation(async (method: string, ...args: unknown[]) => {
            if (method === 'getServiceEnabled') return true;
            if (method === 'getServiceState' || method === 'startService') {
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
                            version: '0.3.4',
                            size: 512 * 1024 * 1024,
                            weightBytes: 950 * 1024 * 1024,
                            tags: ['对话', '多模态'],
                            installed: true,
                            installedState: 'idle',
                            modelType: 'chat',
                            isDefault: true
                        },
                        {
                            id: 'bge-m3',
                            name: 'BGE-M3',
                            type: 'embedding',
                            description: '向量检索',
                            installed: false
                        }
                    ],
                    warnings: []
                };
            }
            if (method === 'getServiceStats') {
                return {
                    serviceEnabled: true,
                    status: 'ready',
                    uptimeSeconds: 100,
                    requestsTotal: 10,
                    failuresTotal: 0,
                    promptTokens: 100,
                    completionTokens: 20,
                    totalTokens: 120,
                    prefillMs: 500,
                    decodeMs: 250,
                    timedRequests: 2,
                    runningModels: 0,
                    hourly: [],
                    models: [
                        {
                            id: 'qwen3.5-0.8b',
                            type: 'chat',
                            state: 'idle',
                            failure: '',
                            rssMb: 512,
                            uptimeSeconds: 0,
                            inflight: 0,
                            queued: 0,
                            running: false,
                            requestsTotal: 4,
                            failuresTotal: 0,
                            promptTokens: 100,
                            completionTokens: 20,
                            totalTokens: 120,
                            prefillMs: 500,
                            decodeMs: 250,
                            timedRequests: 2,
                            hourly: [{ hourStart: 1767571200000, requests: 4 }]
                        }
                    ]
                };
            }
            return originalImpl ? originalImpl(method, ...args) : null;
        });
        try {
            const host = document.createElement('modelcapsule-entry-widget') as HTMLElement;
            document.body.appendChild(host);
            await flush();

            const card = host.querySelector('.mc-card[data-mc-model-id="qwen3.5-0.8b"]') as HTMLElement;
            expect(card).toBeTruthy();
            card.click();
            await flush();

            const detail = host.querySelector('skill-detail-card.mc-detail-card') as any;
            expect(detail).toBeTruthy();
            expect(detail.model.name).toBe('Qwen3.5-0.8B');
            expect(detail.model.subtitle).toContain('聊天模型');
            expect(
                detail.model.metadata.some((item: any) => item.label === '模型 ID' && item.value === 'qwen3.5-0.8b')
            ).toBe(true);
            expect(detail.model.extraSectionsHtml).toContain('data-role="model-status-card"');
            expect(detail.model.extraSectionsHtml).toContain('平均首 Token 时延');
            // rss_mb 是 MB，展示时须换算成字节再格式化（512 MB 不应显示成 KB）
            expect(detail.model.extraSectionsHtml).toContain('内存 512 MB');
            expect(detail.model.actions.map((action: any) => action.id)).toEqual(['uninstall', 'close']);

            // 弹窗打开期间切换主题，弹窗主题属性跟随变化
            document.dispatchEvent(new CustomEvent('opendesk-theme-changed', { detail: { effective: 'dark' } }));
            expect(detail.dataset.theme).toBe('dark');

            detail.dispatchEvent(new CustomEvent('skill-detail-action', { detail: { id: 'close' } }));
            await flush();
            expect(host.querySelector('skill-detail-card.mc-detail-card')).toBeNull();

            // 安装/卸载进行中的卡片不打开详情
            const uninstalled = host.querySelector('.mc-card[data-mc-model-id="bge-m3"]') as HTMLElement;
            (host as any)._busy.set('bge-m3', 'installing');
            uninstalled.click();
            await flush();
            expect(host.querySelector('skill-detail-card.mc-detail-card')).toBeNull();
            (host as any)._busy.delete('bge-m3');

            uninstalled.click();
            await flush();
            const detail2 = host.querySelector('skill-detail-card.mc-detail-card') as any;
            expect(detail2).toBeTruthy();
            expect(detail2.model.extraSectionsHtml || '').not.toContain('data-role="model-status-card"');
            expect(detail2.model.actions.map((action: any) => action.id)).toEqual(['install', 'close']);
            host.remove();
        } finally {
            if (originalImpl) callMainWorld.mockImplementation(originalImpl);
        }
    });

    test('点击设为默认立即刷新默认标记并用 toast 提示成功', async () => {
        const chatModel = {
            id: 'qwen3.5-0.8b',
            name: 'Qwen3.5-0.8B',
            type: 'chat',
            installed: true,
            installedState: 'idle',
            modelType: 'chat',
            modelAlias: 'modelcapsule/qwen3.5-0.8b',
            isDefault: true
        };
        const embedModel = {
            id: 'bge-m3',
            name: 'BGE-M3',
            type: 'embedding',
            installed: true,
            installedState: 'idle',
            modelType: 'embedding',
            modelAlias: 'modelcapsule/bge-m3',
            isDefault: false
        };
        let resolveDefault: (value: unknown) => void = () => undefined;
        const defaultPromise = new Promise((resolve) => {
            resolveDefault = resolve;
        });
        const originalImpl = callMainWorld.getMockImplementation();
        callMainWorld.mockImplementation(async (method: string, ...args: unknown[]) => {
            if (method === 'getServiceEnabled') return true;
            if (method === 'setDefaultModel') return defaultPromise;
            if (method === 'listModels') return { models: [chatModel, embedModel], warnings: [] };
            if (method === 'getServiceState' || method === 'startService') {
                return { status: 'ready', port: 18765, binaryPath: '/tmp/modelcapsule/capsule' };
            }
            if (method === 'getApiInfo') {
                return { baseUrl: 'http://127.0.0.1:18765/v1', apiKey: 'sk-1234' };
            }
            return originalImpl ? originalImpl(method, ...args) : null;
        });
        try {
            const host = document.createElement('modelcapsule-entry-widget') as HTMLElement;
            document.body.appendChild(host);
            await flush();

            const button = host.querySelector(
                '[data-mc-action="set-default"][data-mc-id="bge-m3"]'
            ) as HTMLElement | null;
            expect(button).toBeTruthy();
            button!.click();
            await flush();

            expect(callMainWorld).toHaveBeenCalledWith('setDefaultModel', 'bge-m3');
            // 请求未返回时按钮进入“设置中…”状态
            expect(host.textContent).toContain('设置中…');

            resolveDefault({
                models: [
                    { ...chatModel, isDefault: false },
                    { ...embedModel, isDefault: true }
                ],
                warnings: []
            });
            await flush();

            const cards = Array.from(host.querySelectorAll('.mc-card'));
            const embedCard = cards.find((card) => card.querySelector('.mc-card-id')?.textContent === 'bge-m3');
            const chatCard = cards.find((card) => card.querySelector('.mc-card-id')?.textContent === 'qwen3.5-0.8b');
            expect(embedCard?.querySelector('.mc-badge-default')?.textContent).toContain('默认模型');
            expect(chatCard?.querySelector('.mc-badge-default')).toBeNull();
            expect(host.textContent).not.toContain('设置中…');
            expect(host.querySelector('.mc-toast')?.classList.contains('visible')).toBe(true);
            expect(host.querySelector('.mc-toast')?.textContent).toBe('已将「BGE-M3」设为默认模型');
            host.remove();
        } finally {
            if (originalImpl) callMainWorld.mockImplementation(originalImpl);
        }
    });

    test('安装下载进度更新只刷新进度区域，不重建整张卡片', async () => {
        const originalImpl = callMainWorld.getMockImplementation();
        const subscribers = new Map<string, (event: unknown) => void>();
        const applicationAPI = (window as any).applicationAPI;
        const originalSubscribe = applicationAPI.subscribe;
        applicationAPI.subscribe = async (eventName: string, handler: (event: unknown) => void) => {
            subscribers.set(eventName, handler);
            return () => subscribers.delete(eventName);
        };
        callMainWorld.mockImplementation(async (method: string, ...args: unknown[]) => {
            if (method === 'getServiceEnabled') return true;
            if (method === 'listModels') {
                return {
                    models: [{ id: 'bge-m3', name: 'BGE-M3', type: 'embedding', installed: false }],
                    warnings: []
                };
            }
            if (method === 'installModel') return new Promise(() => undefined);
            return originalImpl ? originalImpl(method, ...args) : null;
        });
        try {
            const host = document.createElement('modelcapsule-entry-widget') as HTMLElement;
            document.body.appendChild(host);
            await flush();

            const button = host.querySelector('[data-mc-action="install"][data-mc-id="bge-m3"]') as HTMLElement | null;
            expect(button).toBeTruthy();
            button!.click();
            await flush();

            const card = host.querySelector('.mc-card[data-mc-model-id="bge-m3"]') as HTMLElement;
            expect(card).toBeTruthy();
            const progressHandler = subscribers.get('installProgress');
            expect(progressHandler).toBeTruthy();

            progressHandler!({ id: 'bge-m3', status: 'installing', phase: 'main', bytes: 50, total: 100 });
            await flush();

            // 卡片节点不被重建，只更新进度条宽度与文案
            expect(host.querySelector('.mc-card[data-mc-model-id="bge-m3"]')).toBe(card);
            expect(host.querySelector('.mc-progress-text')?.textContent).toBe('下载权重 · 50%');
            const bar = host.querySelector('.mc-progress-bar > span') as HTMLElement;
            expect(bar.style.width).toBe('50%');

            progressHandler!({ id: 'bge-m3', status: 'installing', phase: 'main', bytes: 80, total: 100 });
            await flush();
            expect(host.querySelector('.mc-card[data-mc-model-id="bge-m3"]')).toBe(card);
            expect(host.querySelector('.mc-progress-text')?.textContent).toBe('下载权重 · 80%');
            expect((host.querySelector('.mc-progress-bar > span') as HTMLElement).style.width).toBe('80%');
            host.remove();
        } finally {
            applicationAPI.subscribe = originalSubscribe;
            if (originalImpl) callMainWorld.mockImplementation(originalImpl);
        }
    });
});
