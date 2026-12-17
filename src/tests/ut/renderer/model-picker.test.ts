import { expect, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { bindModelPicker } from '../../../renderer/components/model-picker.js';

test('聊天区和工具输出滚动时保持模型菜单与搜索内容，锚点所在工具栏滚动时关闭', () => {
    const { document, window } = parseHTML(`
        <html><body><div id="history"><div id="tool-output"></div></div>
        <div id="toolbar"><button id="model">Model</button></div></body></html>
    `);
    Object.assign(globalThis, { document, window });
    Object.assign(window, { innerWidth: 800, innerHeight: 600 });
    const trigger = document.querySelector<HTMLButtonElement>('#model')!;
    const toolbar = document.querySelector<HTMLElement>('#toolbar')!;
    const picker = bindModelPicker({
        id: 'streaming',
        mount: toolbar,
        trigger,
        t: (key) => key,
        getModels: () => [{ value: 'alias', label: 'Alias', efforts: [''] }],
        getValue: () => ({ model: '', effort: '' }),
        onChange: () => {}
    });
    try {
        trigger.click();
        const panel = document.querySelector<HTMLElement>('#streaming-panel')!;
        const search = panel.querySelector<HTMLInputElement>('input')!;
        search.value = 'alias';
        search.dispatchEvent(new window.Event('input'));

        for (const selector of ['#history', '#tool-output', '#streaming-list']) {
            // LinkeDOM 用冒泡将合成 scroll 交给 document；真实浏览器由捕获监听接收。
            document.querySelector(selector)!.dispatchEvent(new window.Event('scroll', { bubbles: true }));
            expect(panel.hidden).toBe(false);
            expect(trigger.getAttribute('aria-expanded')).toBe('true');
            expect(search.value).toBe('alias');
        }

        toolbar.dispatchEvent(new window.Event('scroll', { bubbles: true }));
        expect(panel.hidden).toBe(true);
    } finally {
        picker.destroy();
    }
});

test('shares search and staged selection while allowing a quick default choice', () => {
    const { document, window } = parseHTML('<html><body><button id="model">Model</button></body></html>');
    Object.assign(globalThis, { document, window });
    Object.assign(window, { innerWidth: 800, innerHeight: 600 });
    const trigger = document.querySelector<HTMLButtonElement>('#model')!;
    const choices: { model: string; effort: string }[] = [];
    const picker = bindModelPicker({
        id: 'fixture',
        mount: document.body,
        trigger,
        t: (key) => key,
        getModels: () => [
            { value: '', label: 'Global default', efforts: [''] },
            {
                value: 'alias',
                label: 'Alias',
                modelName: 'provider-model',
                providerName: 'Vendor',
                efforts: ['', 'high'],
                defaultEffort: 'high'
            }
        ],
        getValue: () => ({ model: '', effort: '' }),
        onChange: (value) => choices.push(value),
        selectDefaultOnClick: true
    });
    try {
        const panel = document.querySelector<HTMLElement>('#fixture-panel')!;
        trigger.getBoundingClientRect = () => ({ left: 20, right: 100, top: 10, bottom: 40, width: 80 }) as DOMRect;
        panel.getBoundingClientRect = () =>
            ({ width: panel.style.width === 'max-content' ? 245 : 0, height: 80 }) as DOMRect;
        trigger.click();
        expect(panel.style.width).toBe('245px');
        const search = document.querySelector<HTMLInputElement>('#fixture-search')!;
        search.value = 'vendor';
        search.dispatchEvent(new window.Event('input'));
        expect(document.querySelector('[data-model-alias=""]')).toBeNull();
        document.querySelector<HTMLButtonElement>('[data-model-alias=alias]')!.click();
        expect(choices).toEqual([{ model: 'alias', effort: 'high' }]);
        expect(trigger.getAttribute('aria-expanded')).toBe('false');

        trigger.click();
        const global = document.querySelector<HTMLButtonElement>('[data-model-alias=""]')!;
        global.dispatchEvent(
            Object.assign(new window.Event('keydown', { bubbles: true, cancelable: true }), { key: 'ArrowRight' })
        );
        document.querySelector<HTMLButtonElement>('[data-effort-value=""]')!.click();
        expect(choices.at(-1)).toEqual({ model: '', effort: '' });
    } finally {
        picker.destroy();
    }
});

test('keeps the checkmark right after the model name and lets a row click pick the default effort', () => {
    const { document, window } = parseHTML('<html><body><button id="model">Model</button></body></html>');
    Object.assign(globalThis, { document, window });
    Object.assign(window, { innerWidth: 800, innerHeight: 600 });
    const trigger = document.querySelector<HTMLButtonElement>('#model')!;
    const choices: { model: string; effort: string }[] = [];
    const picker = bindModelPicker({
        id: 'row-click',
        mount: document.body,
        trigger,
        t: (key) => key,
        getModels: () => [
            { value: 'alias', label: 'Alias', vision: true, efforts: ['', 'high'] },
            { value: 'other', label: 'Other', efforts: ['', 'low'], defaultEffort: 'low' }
        ],
        getValue: () => ({ model: 'alias', effort: 'high' }),
        onChange: (value) => choices.push(value),
        selectDefaultOnClick: true
    });
    try {
        const panel = document.querySelector<HTMLElement>('#row-click-panel')!;
        trigger.getBoundingClientRect = () => ({ left: 20, right: 100, top: 10, bottom: 40, width: 80 }) as DOMRect;
        panel.getBoundingClientRect = () => ({ width: 200, height: 80 }) as DOMRect;
        trigger.click();
        const row = document.querySelector<HTMLButtonElement>('[data-model-alias="alias"]')!;
        // 勾在名称后、徽标前（中间靠弹性占位撑开），右侧徽标不会因为多出一个勾而错位
        const html = row.innerHTML;
        expect(html.indexOf('ctx-label')).toBeLessThan(html.indexOf('od-dropdown-checkmark'));
        expect(html.indexOf('od-dropdown-checkmark')).toBeLessThan(html.indexOf('od-model-picker-spacer'));
        expect(html.indexOf('od-model-picker-spacer')).toBeLessThan(html.indexOf('ctx-badge'));

        // 展开箭头仍然负责打开档位菜单
        row.querySelector<HTMLElement>('.od-model-picker-expand')!.click();
        expect(choices).toEqual([]);
        expect(document.querySelector<HTMLElement>('#row-click-effort-submenu')!.hidden).toBe(false);

        // 点当前模型是关闭面板的顺手操作，不能把已选档位静默降级成默认档位
        row.click();
        expect(choices).toEqual([{ model: 'alias', effort: 'high' }]);
        expect(trigger.getAttribute('aria-expanded')).toBe('false');

        // 点其它模型名 = 选中该模型的默认档位
        trigger.click();
        document.querySelector<HTMLButtonElement>('[data-model-alias="other"]')!.click();
        expect(choices.at(-1)).toEqual({ model: 'other', effort: 'low' });
    } finally {
        picker.destroy();
    }
});

test('falls back to the default effort when the stored one is no longer offered', () => {
    const { document, window } = parseHTML('<html><body><button id="model">Model</button></body></html>');
    Object.assign(globalThis, { document, window });
    Object.assign(window, { innerWidth: 800, innerHeight: 600 });
    const trigger = document.querySelector<HTMLButtonElement>('#model')!;
    const choices: { model: string; effort: string }[] = [];
    const picker = bindModelPicker({
        id: 'stale-effort',
        mount: document.body,
        trigger,
        t: (key) => key,
        getModels: () => [{ value: 'alias', label: 'Alias', efforts: ['', 'low'], defaultEffort: 'low' }],
        // 任务里存着旧档位 high，但该模型已不支持，不能原样写回过期取值
        getValue: () => ({ model: 'alias', effort: 'high' }),
        onChange: (value) => choices.push(value),
        selectDefaultOnClick: true
    });
    try {
        trigger.getBoundingClientRect = () => ({ left: 20, right: 100, top: 10, bottom: 40, width: 80 }) as DOMRect;
        document.querySelector<HTMLElement>('#stale-effort-panel')!.getBoundingClientRect = () =>
            ({ width: 200, height: 80 }) as DOMRect;
        trigger.click();
        document.querySelector<HTMLButtonElement>('[data-model-alias="alias"]')!.click();
        expect(choices).toEqual([{ model: 'alias', effort: 'low' }]);
    } finally {
        picker.destroy();
    }
});

test('keeps row click as "open the effort submenu" when the shortcut is not enabled', () => {
    const { document, window } = parseHTML('<html><body><button id="model">Model</button></body></html>');
    Object.assign(globalThis, { document, window });
    Object.assign(window, { innerWidth: 800, innerHeight: 600 });
    const trigger = document.querySelector<HTMLButtonElement>('#model')!;
    const choices: { model: string; effort: string }[] = [];
    const picker = bindModelPicker({
        id: 'row-expand',
        mount: document.body,
        trigger,
        t: (key) => key,
        getModels: () => [{ value: 'alias', label: 'Alias', efforts: ['', 'high'] }],
        getValue: () => ({ model: '', effort: '' }),
        onChange: (value) => choices.push(value)
    });
    try {
        trigger.getBoundingClientRect = () => ({ left: 20, right: 100, top: 10, bottom: 40, width: 80 }) as DOMRect;
        document.querySelector<HTMLElement>('#row-expand-panel')!.getBoundingClientRect = () =>
            ({ width: 200, height: 80 }) as DOMRect;
        trigger.click();
        document.querySelector<HTMLButtonElement>('[data-model-alias="alias"]')!.click();
        // 默认行为（todomgr 等调用方）仍是先展开档位菜单，不会一点就切换模型
        expect(choices).toEqual([]);
        expect(document.querySelector<HTMLElement>('#row-expand-effort-submenu')!.hidden).toBe(false);

        document.querySelector<HTMLButtonElement>('[data-effort-value="high"]')!.click();
        expect(choices).toEqual([{ model: 'alias', effort: 'high' }]);
    } finally {
        picker.destroy();
    }
});
