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

test('Sheets preview lets only primary scrollbar presses through the grid guard after resize', () => {
    const { window } = parseHTML(
        '<html><head></head><body><div id="univer-container"><canvas id="univer-sheet-main-canvas_file-1"></canvas><canvas id="univer-doc-main-canvas"></canvas></div></body></html>'
    );
    installOfficePreview(window, '?mode=preview');
    let right = 470;
    const press = (x: number, y: number, button = 0, index = 0) => {
        const canvas = window.document.querySelectorAll('canvas')[index];
        canvas.getBoundingClientRect = () => ({ left: 50, top: 20, right, bottom: 420 }) as DOMRect;
        const event = new window.Event('pointerdown', { bubbles: true, cancelable: true });
        return canvas.dispatchEvent(Object.assign(event, { clientX: x, clientY: y, button }));
    };
    expect(press(120, 415)).toBe(true);
    expect(press(465, 80)).toBe(true);
    expect(press(120, 409)).toBe(false);
    expect(press(459, 80)).toBe(false);
    expect(press(120, 415, 2)).toBe(false);
    expect(press(120, 415, 0, 1)).toBe(false);
    expect(press(120, 425)).toBe(false);
    right = 910;
    expect(press(465, 80)).toBe(false);
    expect(press(904, 80)).toBe(true);
});

test('Sheets preview allows keyboard selection and copy but keeps editing blocked', () => {
    const { window } = parseHTML(
        '<html><head></head><body><div id="univer-container"><canvas id="univer-sheet-main-canvas_file-2"></canvas></div></body></html>'
    );
    installOfficePreview(window, '?mode=preview');
    const canvas = window.document.querySelector('canvas')!;
    const keyDown = (key: string, modifiers: Partial<KeyboardEvent> = {}) =>
        canvas.dispatchEvent(
            Object.assign(new window.Event('keydown', { bubbles: true, cancelable: true }), { key, ...modifiers })
        );
    expect(keyDown('ArrowLeft')).toBe(true);
    expect(keyDown('ArrowDown', { shiftKey: true })).toBe(true);
    expect(keyDown('PageDown')).toBe(true);
    expect(keyDown('c', { ctrlKey: true })).toBe(true);
    expect(keyDown('c', { metaKey: true })).toBe(true);
    for (const key of ['Delete', 'Backspace', 'F2', 'Enter', 'c']) expect(keyDown(key)).toBe(false);
    for (const key of ['v', 'x', 's', 'z']) expect(keyDown(key, { ctrlKey: true })).toBe(false);
});

test('Word previews allow native text selection without enabling editing or dragging content', () => {
    const { window } = parseHTML(
        '<html><head></head><body><div class="editor-scroll"><div class="doc-live"><p>Sample</p></div></div></body></html>'
    );
    installOfficePreview(window, '?mode=preview');
    const text = window.document.querySelector('p')!;
    const dispatch = (type: string) =>
        text.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), { button: 0 }));
    for (const name of ['pointerdown', 'mousedown', 'mouseup', 'copy']) expect(dispatch(name)).toBe(true);
    for (const name of ['beforeinput', 'dragstart', 'cut', 'paste', 'drop']) expect(dispatch(name)).toBe(false);
});
