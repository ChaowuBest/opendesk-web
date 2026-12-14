import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { parse } from 'yaml';
import * as locale from '../../../renderer/locale.js';
import * as icons from '../../../common/ui-icons.js';
import * as escape from '../../../common/utils/escape.js';

const categories = [
    { id: 'recommend', label: '为你推荐', label_en: 'Recommended', icon: 'fa-star', items: [] },
    { id: 'writing', label: '写作', label_en: 'Writing', icon: 'fa-pen', items: [] }
];

let dom: any;
let host: HTMLElement;
let panel: any;
let dispose: () => void;
let settingListeners: Array<(setting: { locale: string }) => void>;
let setupHome: typeof import('../../../main/applications/inspiration/renderer/home-integration.js').setupInspirationHomeIntegration;

const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeAll(async () => {
    dom = parseHTML('<html><body></body></html>').window;
    Object.assign(globalThis, {
        window: dom,
        document: dom.document,
        HTMLElement: dom.HTMLElement,
        customElements: dom.customElements,
        CustomEvent: dom.CustomEvent,
        MutationObserver: dom.MutationObserver
    });
    const source = readFileSync(new URL('../../../renderer/components/recommendation.ts', import.meta.url), 'utf8');
    const compiled = ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true }
    }).outputText;
    // Run the real component with Vite's raw resource imports supplied explicitly.
    runInNewContext(compiled, {
        window: dom,
        document: dom.document,
        HTMLElement: dom.HTMLElement,
        customElements: dom.customElements,
        CustomEvent: dom.CustomEvent,
        console,
        exports: {},
        require: (name: string) => {
            if (name === 'yaml') return { parse };
            if (name.endsWith('.yaml?raw')) return JSON.stringify(categories);
            if (name.endsWith('.css?raw')) return '';
            if (name.endsWith('/ui-icons.js')) return icons;
            if (name === '../locale.js') return locale;
            if (name.endsWith('/common/utils/escape.js')) return escape;
            throw new Error(`Unexpected component import: ${name}`);
        }
    });
    ({ setupInspirationHomeIntegration: setupHome } =
        await import('../../../main/applications/inspiration/renderer/home-integration.js'));
});

beforeEach(() => {
    settingListeners = [];
    dom.settingAPI = {
        loadSettingObject: async () => ({ locale: 'en-US' }),
        onSettingChanged: (callback: (setting: { locale: string }) => void) => {
            settingListeners.push(callback);
            return () => {
                settingListeners = settingListeners.filter((item) => item !== callback);
            };
        }
    };
    dom.globalControlAPI = { openInspiration: jest.fn() };
    host = document.createElement('div');
    host.innerHTML = '<recommendation-panel id="home-recommendation"></recommendation-panel>';
    document.body.append(host);
    panel = host.querySelector('recommendation-panel');
    dispose = setupHome(host, 'en-US').dispose;
});

afterEach(() => {
    dispose?.();
    host?.remove();
});

test('mounts the shortcut inside the recommended content frame outside its scrolling list', async () => {
    await settle();
    const entry = host.querySelector<HTMLElement>('#hp-inspiration-entry')!;
    expect(entry).not.toBeNull();
    expect(entry.closest('.rec-panel')).not.toBeNull();
    expect(entry.parentElement?.parentElement?.classList.contains('rec-content')).toBe(true);
    expect(entry.closest('.rec-scroll')).toBeNull();
    expect(entry.textContent).toContain('Explore what you can create with Inspiration');
    entry.click();
    expect(dom.globalControlAPI.openInspiration).toHaveBeenCalledTimes(1);
});

test('restores the same functioning shortcut after tab changes and searches', async () => {
    await settle();
    const entry = host.querySelector<HTMLElement>('#hp-inspiration-entry')!;
    panel.querySelector('[data-category-id="writing"]').click();
    expect(host.querySelector('#hp-inspiration-entry')).toBeNull();
    panel.querySelector('[data-category-id="recommend"]').click();
    expect(host.querySelector('#hp-inspiration-entry')).toBe(entry);
    panel.showSearchTab({ query: 'example' });
    expect(host.querySelector('#hp-inspiration-entry')).toBeNull();
    panel.hideSearchTab();
    expect(host.querySelector('#hp-inspiration-entry')).toBe(entry);
    entry.click();
    expect(dom.globalControlAPI.openInspiration).toHaveBeenCalledTimes(1);
});

test('preserves the button and listener when settings and panel data rebuild its DOM', async () => {
    await settle();
    const entry = host.querySelector<HTMLElement>('#hp-inspiration-entry')!;
    for (const listener of settingListeners) listener({ locale: 'zh-CN' });
    expect(host.querySelector('#hp-inspiration-entry')).toBe(entry);
    panel.setData({ categories });
    expect(host.querySelector('#hp-inspiration-entry')).toBe(entry);
    entry.click();
    expect(dom.globalControlAPI.openInspiration).toHaveBeenCalledTimes(1);
});

test('releases the footer on disposal so later rendering does not recreate it', async () => {
    await settle();
    expect(host.querySelector('#hp-inspiration-entry')).not.toBeNull();
    dispose();
    panel.setData({ categories });
    expect(host.querySelector('#hp-inspiration-entry')).toBeNull();
});
