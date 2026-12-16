import { expect, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { installOfficePreview } from '../../../renderer/applications/office/readOnlyPreview.js';

test('preview blocks editing events but keeps scrolling and slide and sheet navigation', () => {
    const { window } = parseHTML(
        '<html><head></head><body><div class="slide-list"><div class="thumb"></div></div><div id="univer-container"><div data-u-comp="slide-tab-item"></div></div><canvas></canvas></body></html>'
    );
    const dispatch = (selector: string, name: string) =>
        window.document
            .querySelector(selector)!
            .dispatchEvent(new window.Event(name, { bubbles: true, cancelable: true }));
    expect(installOfficePreview(window, '?mode=tab')).toBe(false);
    expect(dispatch('canvas', 'keydown')).toBe(true);
    expect(installOfficePreview(window, '?mode=preview')).toBe(true);
    for (const name of ['beforeinput', 'paste', 'drop', 'keydown', 'pointerdown', 'click', 'contextmenu']) {
        expect(dispatch('canvas', name)).toBe(false);
    }
    expect(dispatch('canvas', 'wheel')).toBe(true);
    expect(dispatch('.thumb', 'click')).toBe(true);
    const tab = window.document.querySelector('[data-u-comp]')!;
    tab.setAttribute('aria-selected', 'false');
    expect(dispatch('[data-u-comp]', 'pointerdown')).toBe(true);
    tab.setAttribute('aria-selected', 'true');
    expect(dispatch('[data-u-comp]', 'pointerdown')).toBe(false);
    expect(dispatch('[data-u-comp]', 'dblclick')).toBe(false);
});
