import { afterEach, beforeAll, expect, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { translateInspiration } from '../../../main/applications/inspiration/locale/index.js';
import { createInspirationTranslator } from '../../../main/applications/inspiration/locale/renderer.js';
import { zhCn } from '../../../main/applications/inspiration/locale/zh-cn.js';
import { enUs } from '../../../main/applications/inspiration/locale/en-us.js';

let setupHome: typeof import('../../../main/applications/inspiration/renderer/home-integration.js').setupInspirationHomeIntegration;
let integration: ReturnType<typeof setupHome> | undefined;

beforeAll(async () => {
    const dom = parseHTML('<!doctype html><html><body></body></html>').window;
    Object.assign(globalThis, {
        window: dom,
        document: dom.document,
        HTMLElement: dom.HTMLElement,
        CustomEvent: dom.CustomEvent,
        MutationObserver: dom.MutationObserver
    });
    ({ setupInspirationHomeIntegration: setupHome } =
        await import('../../../main/applications/inspiration/renderer/home-integration.js'));
});

afterEach(() => {
    integration?.dispose();
    document.body.replaceChildren();
});

test('module catalogs provide the same non-empty translation keys in both languages', () => {
    expect(Object.keys(enUs).sort()).toEqual(Object.keys(zhCn).sort());
    for (const catalog of [zhCn, enUs]) {
        expect(Object.values(catalog).every((value) => value.trim().length > 0)).toBe(true);
    }
});

test('main and renderer translations use the selected locale and interpolate context', () => {
    const key = 'renderer.inspiration.caseCount';
    expect(translateInspiration('en-US', key, { count: 3 })).toBe('3 curated cases');
    expect(translateInspiration('zh-CN', key, { count: 3 })).toBe('3 个精选案例');
    expect(createInspirationTranslator({ locale: 'zh-CN', resolved_locale: 'en-US' })(key, { count: 3 })).toBe(
        '3 个精选案例'
    );
    expect(createInspirationTranslator({ locale: 'auto', resolved_locale: 'en-US' })(key, { count: 3 })).toBe(
        '3 curated cases'
    );
    expect(translateInspiration('en-US', 'unknown.key')).toBe('unknown.key');
});

test('homepage integration uses its selected locale without the host global catalog', () => {
    const host = document.createElement('div');
    Object.assign(host, { t: (key: string) => key });
    host.innerHTML =
        '<recommendation-panel id="home-recommendation"><div data-category-footer></div></recommendation-panel><div data-inspiration-home-hint></div>' +
        '<div id="agent-input-main"></div>';
    const recommendation = host.querySelector('#home-recommendation') as HTMLElement & {
        setCategoryFooter(category: string, footer: HTMLElement | null): void;
    };
    recommendation.setCategoryFooter = (_category, footer) => {
        recommendation.querySelector('[data-category-footer]')!.replaceChildren(...(footer ? [footer] : []));
    };
    document.body.append(host);
    integration = setupHome(host, { locale: 'zh-CN' });
    expect(host.querySelector('#hp-inspiration-entry')?.textContent).toContain('去灵感，发现可以做什么');
    expect(host.querySelector('#hp-inspiration-local-hint')?.textContent).toBe(
        translateInspiration('zh-CN', 'renderer.inspiration.localOnlyHint')
    );
});
