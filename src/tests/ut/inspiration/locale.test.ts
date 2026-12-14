import { afterEach, beforeAll, expect, test } from '@jest/globals';
import { readFileSync, readdirSync } from 'node:fs';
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

test('every builtin language pack provides every inspiration catalog key', () => {
    // 灵感词条在语言包中按 inspiration.<key> 域覆盖提供；缺词条会让该语言回退 en-US
    // （如语言筛选「仅当前语言」、社区名称校验错误等），此审计防止词表新增 key 后语言包脱节
    const packDirectory = new URL('../../../../resources/plugins/language-packs/locales/', import.meta.url);
    const keys = new Set([...Object.keys(zhCn), ...Object.keys(enUs)]);
    for (const file of readdirSync(packDirectory).filter((name) => name.endsWith('.json'))) {
        const pack = JSON.parse(readFileSync(new URL(file, packDirectory), 'utf8')) as Record<string, string>;
        const missing = [...keys].filter((key) => pack[`inspiration.${key}`] === undefined);
        expect(`${file}: ${missing.join(', ')}`).toBe(`${file}: `);
    }
});

test('main and renderer translations use the selected locale and interpolate context', () => {
    const key = 'renderer.inspiration.version';
    expect(translateInspiration('en-US', key, { version: 3 })).toBe('Version 3');
    expect(translateInspiration('zh-CN', key, { version: 3 })).toBe('版本 3');
    expect(createInspirationTranslator({ locale: 'zh-CN', resolved_locale: 'en-US' })(key, { version: 3 })).toBe(
        '版本 3'
    );
    expect(createInspirationTranslator({ locale: 'auto', resolved_locale: 'en-US' })(key, { version: 3 })).toBe(
        'Version 3'
    );
    expect(translateInspiration('en-US', 'unknown.key')).toBe('unknown.key');
});

test('non-builtin locales resolve from language pack increments and fall back to en-US', () => {
    // 模拟 preload 注入的语言包快照：日语增量按 inspiration.<key> 域覆盖提供文案
    const localeAPI = window as unknown as { localeAPI?: unknown };
    localeAPI.localeAPI = {
        getLocalePacks: () => ({
            incrementsByTag: {
                'ja-JP': { 'inspiration.renderer.inspiration.makeYours': 'ワンクリックで再現' }
            },
            fallbackByTag: {},
            availableLocales: ['zh-CN', 'en-US', 'ja-JP']
        })
    };
    expect(translateInspiration('ja-JP', 'renderer.inspiration.makeYours')).toBe('ワンクリックで再現');
    // 语言包未覆盖的词条回退到内置 en-US 词典，而不是 zh-CN
    expect(translateInspiration('ja-JP', 'renderer.inspiration.version', { version: 3 })).toBe('Version 3');
    delete localeAPI.localeAPI;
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
