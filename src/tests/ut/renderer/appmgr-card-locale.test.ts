import { beforeAll, expect, test } from '@jest/globals';
import { readFileSync, readdirSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { enUs } from '../../../main/applications/appmgr/locale/en-us.js';
import { zhCn } from '../../../main/applications/appmgr/locale/zh-cn.js';

const directory = new URL('../../../../resources/plugins/language-packs/locales/', import.meta.url);
const packs = Object.fromEntries(
    readdirSync(directory).map((file) => [
        file.replace('.json', ''),
        JSON.parse(readFileSync(new URL(file, directory), 'utf8'))
    ])
);

beforeAll(async () => {
    const { window } = parseHTML('<html><body></body></html>');
    Object.assign(globalThis, {
        window,
        document: window.document,
        HTMLElement: window.HTMLElement,
        customElements: window.customElements
    });
    (window as any).localeAPI = {
        getLocalePacks: () => ({
            incrementsByTag: packs,
            fallbackByTag: {},
            availableLocales: ['en-US', 'zh-CN', ...Object.keys(packs)]
        })
    };
    await import('../../../main/applications/appmgr/renderer/entry.js');
});

test('App Studio renders every built-in card in the active language', () => {
    for (const [locale, dictionary] of Object.entries({ 'en-US': enUs, 'zh-CN': zhCn, ...packs })) {
        document.documentElement.lang = locale;
        const widget = document.createElement('appmgr-entry-widget') as any;
        widget.activeTab = 'builtin';
        widget.builtinApps = [
            { name: 'Mailbox', bundleName: 'mailbox' },
            { name: 'Notes', bundleName: 'notes' }
        ];
        widget.shadowRoot.innerHTML = widget.renderCurrentTab();
        widget.updateLocalizedLabels();
        const cards = widget.shadowRoot.querySelectorAll('.app-card') as NodeListOf<Element>;
        expect(cards).toHaveLength(widget.builtinApps.length);
        for (const [index, card] of Array.from(cards).entries()) {
            expect(card.querySelector('.card-title')?.textContent).toBe(widget.builtinApps[index].name);
            for (const [selector, key] of [
                ['.card-desc', 'builtinDescription'],
                ['.pill', 'systemApp']
            ]) {
                const expected = dictionary['renderer.appmgr.' + key];
                expect(typeof expected).toBe('string');
                expect(card.querySelector(selector)?.textContent).toBe(expected);
            }
        }
    }
});

test('installed app cards and their editor localize the controls and preserve app data', () => {
    document.documentElement.lang = 'ja-JP';
    const widget = document.createElement('appmgr-entry-widget') as any;
    const app = {
        name: '我的应用',
        bundleName: 'my-app',
        versions: [{ versionId: 'v1', versionName: '第一版' }],
        currentVersionId: 'v1'
    };
    widget.userApps = [app];
    widget.shadowRoot.innerHTML = widget.renderCurrentTab();
    widget.updateLocalizedLabels();
    const root = widget.shadowRoot;
    expect(root.querySelector('.card-desc').textContent).toBe('説明なし');
    expect(root.querySelector('.card-title').textContent).toBe(app.name);
    expect(root.querySelector('.pill').textContent).toBe('第一版');
    expect(root.querySelector('[data-action="edit"]').title).toBe('編集');
    widget.editingApp = app;
    widget.modifyStatus = { key: 'renderer.appmgr.modifyFailed', params: { error: '<detail>' } };
    root.innerHTML = widget.renderEditor();
    widget.updateLocalizedLabels();
    expect(root.querySelector('[data-action="back"] svg')).toBeTruthy();
    expect(root.querySelector('[data-action="back"]').textContent.trim()).toBe('戻る');
    expect(root.querySelector('.version-meta').textContent).toBe('ID v1 · 親バージョン：なし');
    expect(root.querySelector('.modify-status-line').textContent).toBe('変更依頼を作成できませんでした：<detail>');
});
