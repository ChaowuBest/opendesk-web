import { expect, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { bindModelPicker } from '../../../renderer/components/model-picker.js';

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
        trigger.getBoundingClientRect = () => ({ left: 20, right: 100, top: 10, bottom: 40, width: 80 } as DOMRect);
        panel.getBoundingClientRect = () => ({ width: panel.style.width === 'max-content' ? 245 : 0, height: 80 } as DOMRect);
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
