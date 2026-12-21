import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { createRendererTranslator } from '../../../renderer/locale.ts';

describe('setting-panel locale switch', () => {
    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            CustomEvent: window.CustomEvent,
            Event: window.Event,
            customElements: window.customElements,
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

        await import('../../../renderer/components/settingpanel.js');
    });

    beforeEach(() => {
        document.body.innerHTML = '';
        window.notificationAPI = {
            sendNotification: jest.fn(async () => undefined)
        };
    });

    function createPanel(locale: string = 'zh-CN') {
        const panel = document.createElement('setting-panel') as any;
        panel.currentData = {
            locale,
            resolved_locale: locale,
            gui_config: {},
            debug: {},
            environ: {},
            applications: {},
            providers: [],
            models: []
        };
        panel.gatewayHostOptions = [
            { value: 'none', label: '无' },
            { value: '127.0.0.1', label: '127.0.0.1' }
        ];
        panel._t = createRendererTranslator(panel.currentData);
        return panel;
    }

    test.each([
        [1, '1 modèle associé.'],
        [2, '2 modèles associés.']
    ] as const)('法语提供方删除提示根据 %i 个模型选择词条', (count, expected) => {
        const entries = JSON.parse(
            readFileSync(
                new URL('../../../../resources/plugins/language-packs/locales/fr-FR.json', import.meta.url),
                'utf8'
            )
        );
        const snapshot = { availableLocales: ['fr-FR'], incrementsByTag: { 'fr-FR': entries }, fallbackByTag: {} };
        window.localeAPI = { getLocalePacks: () => snapshot };
        try {
            const panel = createPanel('fr-FR');
            panel.currentData.providers = [{ name: 'demo' }];
            panel.currentData.models = Array.from({ length: count }, () => ({ provider_name: 'demo' }));
            panel.showModal = jest.fn();
            panel.deleteProvider(0);
            expect(panel.showModal).toHaveBeenCalledWith(expect.stringContaining(expected));
        } finally {
            delete window.localeAPI;
        }
    });

    function getNavLabels(panel: any): string[] {
        return Array.from(panel.querySelectorAll('.sp-nav-item[data-tab]')).map(
            (btn: Element) => btn.textContent?.trim() || ''
        );
    }

    test('refreshAll updates sidebar tab labels after language switch to English', () => {
        const panel = createPanel('zh-CN');

        panel.render();

        // Initial labels should be Chinese
        const zhLabels = getNavLabels(panel);
        expect(zhLabels.some((l) => l.includes('模型设置'))).toBe(true);
        expect(zhLabels.some((l) => l.includes('任务设置'))).toBe(true);
        expect(zhLabels.some((l) => l.includes('通用设置'))).toBe(true);

        // Switch translator to English and refresh all
        panel.currentData.locale = 'en-US';
        panel.currentData.resolved_locale = 'en-US';
        panel._t = createRendererTranslator(panel.currentData);
        panel.refreshAll();

        // After refreshAll, labels should be English
        const enLabels = getNavLabels(panel);
        expect(enLabels.some((l) => l.includes('Models'))).toBe(true);
        expect(enLabels.some((l) => l.includes('Tasks'))).toBe(true);
        expect(enLabels.some((l) => l.includes('General'))).toBe(true);

        // Old Chinese labels should be gone
        expect(enLabels.some((l) => l.includes('模型设置'))).toBe(false);
        expect(enLabels.some((l) => l.includes('任务设置'))).toBe(false);
    });

    test('refreshAll updates header title and footer after language switch', () => {
        const panel = createPanel('zh-CN');

        panel.render();

        // Initial header should be Chinese
        expect(panel.querySelector('.sp-header-title')?.textContent?.trim()).toBe('设置');
        expect(panel.querySelector('.sp-footer-link')?.textContent?.trim()).toBe('隐私协议');

        // Switch to English
        panel.currentData.locale = 'en-US';
        panel.currentData.resolved_locale = 'en-US';
        panel._t = createRendererTranslator(panel.currentData);
        panel.refreshAll();

        // After refreshAll, header and footer should be English
        expect(panel.querySelector('.sp-header-title')?.textContent?.trim()).toBe('Settings');
        expect(panel.querySelector('.sp-footer-link')?.textContent?.trim()).toBe('Privacy Policy');
    });

    test('refreshAll updates sidebar labels when switching from English back to Chinese', () => {
        const panel = createPanel('en-US');

        panel.render();

        // Initial labels should be English
        const enLabels = getNavLabels(panel);
        expect(enLabels.some((l) => l.includes('Models'))).toBe(true);

        // Switch to Chinese
        panel.currentData.locale = 'zh-CN';
        panel.currentData.resolved_locale = 'zh-CN';
        panel._t = createRendererTranslator(panel.currentData);
        panel.refreshAll();

        // After refreshAll, labels should be Chinese
        const zhLabels = getNavLabels(panel);
        expect(zhLabels.some((l) => l.includes('模型设置'))).toBe(true);
        expect(zhLabels.some((l) => l.includes('任务设置'))).toBe(true);
    });

    test('refreshAll preserves the active tab', () => {
        const panel = createPanel('zh-CN');

        panel.render();

        // Navigate to Tasks tab
        panel._switchTab('tasks');
        expect(panel.querySelector('#tab-tasks')?.classList.contains('hidden')).toBe(false);
        expect(panel.querySelector('#tab-models')?.classList.contains('hidden')).toBe(true);

        // Switch language via refreshAll
        panel.currentData.locale = 'en-US';
        panel.currentData.resolved_locale = 'en-US';
        panel._t = createRendererTranslator(panel.currentData);
        panel.refreshAll();

        // After refreshAll, Tasks tab should still be active
        expect(panel.querySelector('#tab-tasks')?.classList.contains('hidden')).toBe(false);
        expect(panel.querySelector('#tab-models')?.classList.contains('hidden')).toBe(true);
    });

    test('语言选项：默认项之后紧跟中文，其余按字母序且首字母大写', () => {
        (window as any).localeAPI = {
            getLocalePacks: () => ({
                incrementsByTag: {},
                fallbackByTag: {},
                availableLocales: ['de-DE', 'en-US', 'fr-FR', 'id-ID', 'tr-TR', 'zh-CN']
            })
        };
        const panel = createPanel('zh-CN');
        panel.render();

        const options = Array.from(panel.querySelectorAll('#locale-select-options [role="option"]')).map(
            (option: any) => ({
                value: option.getAttribute('value'),
                label: option.textContent?.trim() || ''
            })
        );
        delete (window as any).localeAPI;

        expect(options.map((option) => option.value)).toEqual([
            'auto',
            'zh-CN',
            'de-DE',
            'en-US',
            'fr-FR',
            'id-ID',
            'tr-TR'
        ]);
        expect(options[1].label).toBe('中文');
        // 非中文项统一首字母大写（CLDR 里 fr 环境写作小写 français）
        const otherLabels = options.slice(2).map((option) => option.label);
        for (const label of otherLabels) {
            expect(label.charAt(0)).toBe(label.charAt(0).toUpperCase());
        }
        expect(otherLabels).toContain('Français');
    });

    test('locale-select change 只保存，不本地立即切换（等新语言快照就位后统一刷新）', () => {
        const panel = createPanel('zh-CN');
        const originalTranslator = panel._t;
        panel.saveImmediately = jest.fn(async () => undefined);

        panel.render();
        panel.setUpEventListeners();

        const refreshAllSpy = jest.spyOn(panel, 'refreshAll');

        panel.querySelector('#locale-select').click();
        panel.querySelector('#locale-select-options [value="en-US"]').click();

        // 只触发保存：此刻瘦身快照仍是旧语言的，本地立即切换会先回退英文（闪英文），
        // 等 main 推送新语言快照后的 onLocalePacksChanged 统一重建并刷新
        expect(panel.saveImmediately).toHaveBeenCalledTimes(1);
        expect(panel.currentData.locale).toBe('en-US');
        expect(refreshAllSpy).not.toHaveBeenCalled();
        expect(panel._t).toBe(originalTranslator);

        // 面板文案保持旧语言
        const labels = getNavLabels(panel);
        expect(labels.some((l) => l.includes('模型设置'))).toBe(true);
        expect(labels.some((l) => l.includes('Models'))).toBe(false);
    });

    test('语言包晚到后刷新语言选项，包含新增的 es-419 和 pt-BR', async () => {
        let currentSnapshot = {
            incrementsByTag: {},
            fallbackByTag: {},
            availableLocales: ['en-US', 'zh-CN'],
            revisionsByTag: {}
        };
        const subscribe = jest.fn((_callback: (snapshot: typeof currentSnapshot) => void) => () => undefined);
        const loadSettingObject = jest.fn(async () => ({ locale: 'zh-CN', resolved_locale: 'zh-CN' }));
        (window as any).localeAPI = {
            getLocalePacks: () => currentSnapshot,
            onLocalePacksChanged: subscribe
        };
        (window as any).settingAPI = { loadSettingObject };
        const panel = createPanel('zh-CN');
        Object.defineProperty(panel, 'isConnected', { value: true, configurable: true });
        panel.render();
        panel.setUpEventListeners();
        panel._subscribeLocaleChanges();

        try {
            const afterLocaleLoad = {
                ...currentSnapshot,
                availableLocales: ['en-US', 'es-419', 'pt-BR', 'zh-CN'],
                revisionsByTag: { 'es-419': 1, 'pt-BR': 2 }
            };
            currentSnapshot = afterLocaleLoad;
            const onPackChanged = subscribe.mock.calls[0][0];
            onPackChanged(afterLocaleLoad);
            await Promise.resolve();
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 0));

            const options = Array.from(panel.querySelectorAll('#locale-select-options [role="option"]')).map(
                (option: any) => option.getAttribute('value')
            );
            expect(options).toContain('es-419');
            expect(options).toContain('pt-BR');
        } finally {
            delete (window as any).localeAPI;
            delete (window as any).settingAPI;
        }
    });

    test('keeps the language list open when a theme save rebroadcasts the same language pack snapshot', async () => {
        const snapshot = {
            incrementsByTag: {},
            fallbackByTag: {},
            availableLocales: ['en-US', 'zh-CN'],
            revisionsByTag: {}
        };
        const subscribe = jest.fn((_callback: (data: typeof snapshot) => void) => () => undefined);
        const loadSettingObject = jest.fn(async () => ({ locale: 'en-US', resolved_locale: 'en-US' }));
        window.localeAPI = { getLocalePacks: () => snapshot, onLocalePacksChanged: subscribe };
        window.settingAPI = { loadSettingObject };
        const panel = createPanel('en-US');
        Object.defineProperty(panel, 'isConnected', { value: true, configurable: true });
        panel.render();
        panel.setUpEventListeners();
        const refresh = jest.spyOn(panel, 'refreshAll');
        panel._subscribeLocaleChanges();

        try {
            const onPackChanged = subscribe.mock.calls[0][0];
            const select = panel.querySelector('#locale-select');
            select.click();
            onPackChanged(structuredClone(snapshot));
            await Promise.resolve();

            expect(refresh).not.toHaveBeenCalled();
            expect(select.getAttribute('aria-expanded')).toBe('true');

            onPackChanged({ ...snapshot, availableLocales: [...snapshot.availableLocales, 'fr-FR'] });
            await Promise.resolve();
            expect(refresh).toHaveBeenCalledTimes(1);
        } finally {
            delete window.localeAPI;
            delete window.settingAPI;
        }
    });

    test('切到自动后 main 广播的权威 resolved_locale 纠正面板语言', () => {
        // 场景：面板 currentData.resolved_locale 滞留旧值（tr-TR），用户切到 auto，
        // main 解析结果为 en-US；sidebar 用广播对象所以生效，面板须同样跟随
        const settingChangedHandlers: Array<(data: unknown) => void> = [];
        window.settingAPI = {
            onSettingChanged: jest.fn((callback: (data: unknown) => void) => {
                settingChangedHandlers.push(callback);
                return () => undefined;
            })
        };

        const panel = createPanel('tr-TR');
        panel.currentData.locale = 'auto';
        panel.saveImmediately = jest.fn(async () => undefined);
        // linkedom 下元素未插入文档，伪造判活供订阅回调使用
        Object.defineProperty(panel, 'isConnected', { value: true, configurable: true });

        panel.render();
        panel.setUpEventListeners();
        panel._subscribeLocaleChanges();

        expect(settingChangedHandlers.length).toBe(1);
        const refreshAllSpy = jest.spyOn(panel, 'refreshAll');

        // main 广播权威解析结果 en-US（面板滞留值是 tr-TR）
        settingChangedHandlers[0]({ locale: 'auto', resolved_locale: 'en-US' });

        expect(panel.currentData.resolved_locale).toBe('en-US');
        expect(refreshAllSpy).toHaveBeenCalled();
        const labels = getNavLabels(panel);
        expect(labels.some((l) => l.includes('Models'))).toBe(true);
        expect(labels.some((l) => l.includes('模型设置'))).toBe(false);
    });

    test('语言字段未变的 setting:changed 广播不触发面板刷新', () => {
        const settingChangedHandlers: Array<(data: unknown) => void> = [];
        window.settingAPI = {
            onSettingChanged: jest.fn((callback: (data: unknown) => void) => {
                settingChangedHandlers.push(callback);
                return () => undefined;
            })
        };

        const panel = createPanel('zh-CN');
        panel.saveImmediately = jest.fn(async () => undefined);

        panel.render();
        panel.setUpEventListeners();
        panel._subscribeLocaleChanges();

        const refreshAllSpy = jest.spyOn(panel, 'refreshAll');
        // 无关配置项保存的广播：locale / resolved_locale 均未变化
        settingChangedHandlers[0]({ locale: 'zh-CN', resolved_locale: 'zh-CN', debug: { developer_mode: true } });

        expect(refreshAllSpy).not.toHaveBeenCalled();
    });
});
