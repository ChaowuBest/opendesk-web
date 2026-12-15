import { describe, expect, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import {
    bindDropdownSelects,
    renderDropdownSelect,
    updateDropdownSelect
} from '../../../renderer/components/dropdown-select.js';
import { positionDropdown, renderDropdownPanel } from '../../../renderer/utils/dropdown-list.js';

function fixture(value = 'existing') {
    const { document, window } = parseHTML(
        `<html><body><label id="label">Timezone</label>${renderDropdownSelect({
            id: 'timezone',
            labelId: 'label',
            value,
            options: [
                { value: '', label: 'Default' },
                { value: 'existing', label: 'Existing' },
                { value: 'unavailable', label: 'Unavailable', disabled: true },
                { value: '<zone>', label: 'Zone <img src=x>' }
            ]
        })}</body></html>`
    );
    bindDropdownSelects(document);
    const trigger = document.querySelector<HTMLButtonElement>('#timezone')!;
    const panel = document.querySelector<HTMLElement>('[role=listbox]')!;
    const key = (name: string) =>
        trigger.dispatchEvent(Object.assign(new window.Event('keydown', { cancelable: true }), { key: name }));
    return { document, window, trigger, panel, key };
}

describe('self-rendered single select', () => {
    test('search keeps its query when options refresh and selects only a matching row', () => {
        const { document, window } = parseHTML(
            renderDropdownSelect({
                id: 'windows',
                value: 'screen',
                options: [
                    { value: 'screen', label: 'Screen' },
                    { value: 'note', label: 'Notes' }
                ],
                search: { label: 'Search windows', empty: 'No matches' }
            })
        );
        bindDropdownSelects(document);
        const trigger = document.querySelector<HTMLButtonElement>('#windows')!;
        trigger.click();
        const search = document.querySelector<HTMLInputElement>('#windows-options input')!;
        search.value = 'browser';
        search.dispatchEvent(new window.Event('input'));
        const status = document.querySelector<HTMLElement>('[role=status]')!;
        expect(status.hidden).toBe(false);
        expect(status.textContent).toBe('No matches');
        updateDropdownSelect(trigger, 'screen', [
            { value: 'screen', label: 'Screen' },
            { value: 'browser', label: 'Web browser' }
        ]);
        expect(document.querySelector('#windows-options input')).toBe(search);
        expect(search.value).toBe('browser');
        expect(status.hidden).toBe(true);
        search.dispatchEvent(Object.assign(new window.Event('keydown', { cancelable: true }), { key: 'Enter' }));
        expect(trigger.getAttribute('value')).toBe('browser');
        trigger.click();
        expect(search.value).toBe('');
    });

    test('allows a themed trigger background alongside existing wrapper styles', () => {
        const { document } = parseHTML(
            renderDropdownSelect({
                id: 'view',
                value: 'time',
                options: [{ value: 'time', label: 'Group by time' }],
                style: 'width: auto',
                triggerBackground: 'var(--toolbar-surface)'
            })
        );
        const wrapper = document.getElementById('view')!.parentElement!;
        expect(wrapper.style.width).toBe('auto');
        expect(wrapper.style.getPropertyValue('--od-dropdown-control-bg')).toBe('var(--toolbar-surface)');
        expect(fixture().trigger.parentElement?.hasAttribute('style')).toBe(false);
    });

    test('supports a compact trigger with a wider end-aligned panel and secondary text', () => {
        const { document } = parseHTML(
            renderDropdownSelect({
                id: 'customer',
                value: 'one',
                options: [
                    { value: 'one', label: 'One', description: '<img src=x>' },
                    { value: 'two', label: 'Two' }
                ],
                compact: true,
                matchTriggerWidth: false,
                minPanelWidth: 160,
                panelAlign: 'end',
                showDescription: true
            })
        );
        bindDropdownSelects(document);
        const control = document.querySelector<HTMLButtonElement>('#customer')!;
        const description = control.querySelector<HTMLElement>('.od-dropdown-description')!;
        const panel = document.querySelector<HTMLElement>('#customer-options')!;
        expect(panel.dataset.matchTriggerWidth).toBe('false');
        expect(panel.dataset.minWidth).toBe('160');
        expect(panel.hasAttribute('data-align-end')).toBe(true);
        expect(description.textContent).toBe('<img src=x>');
        expect(document.querySelector('img')).toBeNull();
        control.click();
        panel.querySelector<HTMLButtonElement>('[value=two]')!.click();
        expect(control.getAttribute('value')).toBe('two');
        expect(description.hidden).toBe(true);
    });

    test('renders grouped options and updates disabled state directly without a backing form control', () => {
        const options = [
            { value: '', label: 'Default' },
            { value: 'saved', label: 'Saved', group: 'Provider', disabled: true, title: 'Unavailable' },
            { value: 'ready', label: 'Ready', group: 'Provider' }
        ];
        const { document } = parseHTML(
            renderDropdownSelect({
                id: 'provider',
                label: 'Provider',
                value: 'saved',
                options,
                attributes: 'data-provider-picker'
            })
        );
        bindDropdownSelects(document);
        const trigger = document.querySelector<HTMLButtonElement>('[data-provider-picker]')!;
        expect(document.querySelector('select')).toBeNull();
        expect(document.querySelector('[role=group]')?.getAttribute('aria-label')).toBe('Provider');
        expect(document.querySelector('[value=saved][role=option]')?.getAttribute('title')).toBe('Unavailable');
        let changed = 0;
        trigger.addEventListener('change', () => changed++);
        updateDropdownSelect(trigger, 'ready', options, true);
        expect(trigger.disabled).toBe(true);
        expect(trigger.getAttribute('value')).toBe('ready');
        expect(changed).toBe(0);
        updateDropdownSelect(trigger, 'ready', options, false);
        expect(trigger.disabled).toBe(false);
    });

    test('updates an asynchronous option list in place without dispatching a user change', () => {
        const { document, trigger, panel, key } = fixture();
        let changes = 0;
        trigger.addEventListener('change', () => changes++);
        trigger.click();
        updateDropdownSelect(trigger, 'async', [
            { value: 'async', label: 'New option', displayLabel: 'New' },
            { value: 'end', label: 'Last', leading: '<i aria-hidden="true"></i>' }
        ]);
        expect(document.querySelector('#timezone')).toBe(trigger);
        expect(trigger.getAttribute('value')).toBe('async');
        expect(trigger.querySelector('.od-dropdown-value')?.textContent).toBe('New');
        expect(panel.querySelector('[data-active]')?.textContent).toBe('New option');
        expect(changes).toBe(0);
        key('End');
        key('Enter');
        expect(trigger.getAttribute('value')).toBe('end');
        expect(trigger.querySelector('.od-dropdown-value')?.textContent).toBe('Last');
        expect(panel.querySelector('[aria-selected=true] i')).not.toBeNull();
        expect(changes).toBe(1);
    });

    test('uses the same panel markup for search, custom controls and footer slots', () => {
        const { document } = parseHTML(
            renderDropdownPanel({
                id: 'custom',
                attributes: 'role="dialog" aria-label="Choose"',
                header: '<input type="search">',
                content: '<label><input type="checkbox">Option</label>',
                footer: '<button type="button">Apply</button>'
            })
        );
        const panel = document.querySelector<HTMLElement>('#custom')!;
        expect(panel.classList.contains('od-dropdown-panel')).toBe(true);
        expect(panel.hidden).toBe(true);
        expect(Array.from(panel.children).map((element) => element.tagName)).toEqual(['INPUT', 'LABEL', 'BUTTON']);
    });

    test('moves the active option by keyboard without committing, skips disabled options and cancels with Escape', () => {
        const { trigger, panel, key } = fixture();
        expect(trigger.getAttribute('value')).toBe('existing');
        expect(panel.hidden).toBe(true);

        key('ArrowDown');
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        expect(panel.querySelector('[data-active]')?.textContent).toBe('Existing');
        key('ArrowDown');
        expect(panel.querySelector('[data-active]')?.textContent).toBe('Zone <img src=x>');
        expect(trigger.getAttribute('value')).toBe('existing');
        expect(panel.querySelector('[aria-selected=true]')?.textContent).toBe('Existing');

        key('Escape');
        expect(panel.hidden).toBe(true);
        expect(trigger.hasAttribute('aria-activedescendant')).toBe(false);
        expect(trigger.getAttribute('value')).toBe('existing');
    });

    test('commits once per changed value and preserves the event contract used by the settings forms', () => {
        const { document, trigger, panel, key } = fixture();
        const changes: string[] = [];
        document.body.addEventListener('change', (event) =>
            changes.push((event.target as Element).getAttribute('value')!)
        );
        bindDropdownSelects(document);
        trigger.click();
        key('End');
        key('Enter');
        expect(trigger.getAttribute('value')).toBe('<zone>');
        expect(trigger.querySelector('.od-dropdown-value')?.textContent).toBe('Zone <img src=x>');
        expect(document.querySelector('img')).toBeNull();
        expect(panel.hidden).toBe(true);
        expect(changes).toEqual(['<zone>']);

        trigger.click();
        key('Enter');
        expect(changes).toEqual(['<zone>']);

        trigger.click();
        panel.querySelector<HTMLButtonElement>('[value=""]')?.click();
        expect(trigger.getAttribute('value')).toBe('');
        expect(changes).toEqual(['<zone>', '']);
    });

    test('keeps a missing configured value unset until the user makes a choice', () => {
        const { trigger, panel, key } = fixture('missing');
        expect(trigger.getAttribute('value')).toBe('');
        expect(trigger.querySelector('.od-dropdown-value')?.textContent).toBe('Default');
        expect(panel.querySelector('[aria-selected=true]')).toBeNull();
        key('z');
        expect(panel.hidden).toBe(false);
        expect(panel.querySelector('[data-active]')?.textContent).toBe('Zone <img src=x>');
        let changes = 0;
        trigger.addEventListener('change', () => changes++);
        key('Home');
        key('Enter');
        expect(panel.querySelector('[aria-selected=true]')?.textContent).toBe('Default');
        expect(changes).toBe(1);
    });

    test('chat area scrolling keeps the panel open while the anchor container scrolling closes it', () => {
        const { document, window, trigger, panel } = fixture();
        // linkedom 不提供 innerWidth，缺省时 open() 会跳过定位与滚动监听（会让用例变成假绿灯）；
        // positionDropdown 与监听器都走全局 window，需要临时挂上这套 DOM。
        const previousDocument = globalThis.document;
        const previousWindow = globalThis.window;
        Object.assign(window, { innerWidth: 800, innerHeight: 600 });
        trigger.getBoundingClientRect = () =>
            ({ left: 20, right: 100, top: 10, bottom: 40, width: 80, height: 30 }) as DOMRect;
        try {
            Object.assign(globalThis, { document, window });
            trigger.click();
            expect(panel.hidden).toBe(false);

            // 聊天记录/工具输出滚动不在锚点祖先链上：agent 流式输出会自动滚动，不能关掉面板
            const history = document.createElement('div');
            document.body.appendChild(history);
            history.dispatchEvent(new window.Event('scroll', { bubbles: true }));
            expect(panel.hidden).toBe(false);

            // 面板自身滚动只重新定位，不关闭
            panel.dispatchEvent(new window.Event('scroll', { bubbles: true }));
            expect(panel.hidden).toBe(false);

            // 锚点所在的滚动容器滚动才关闭
            document.body.dispatchEvent(new window.Event('scroll', { bubbles: true }));
            expect(panel.hidden).toBe(true);
        } finally {
            Object.assign(globalThis, { document: previousDocument, window: previousWindow });
        }
    });
});

describe('dropdown panel width', () => {
    test.each([
        { placement: {}, natural: 156, width: 80, left: 110 },
        { placement: { matchTriggerWidth: true, minWidth: 150 }, natural: 156, width: 80, left: 110 },
        { placement: { matchTriggerWidth: false }, natural: 132, width: 132, left: 110 },
        { placement: { matchTriggerWidth: false, align: 'end' as const }, natural: 132, width: 132, left: 58 },
        { placement: { matchTriggerWidth: false, align: 'end' as const }, natural: 40, width: 40, left: 150 },
        { placement: { matchTriggerWidth: false, align: 'end' as const }, natural: 420, width: 244, left: 8 }
    ])('positions $placement with a natural width of $natural', ({ placement, natural, width, left }) => {
        const { document, window, trigger, panel } = fixture();
        const previousDocument = globalThis.document;
        const previousWindow = globalThis.window;
        const rect = (x: number, y: number, w: number, h: number): DOMRect => ({
            x,
            y,
            left: x,
            top: y,
            right: x + w,
            bottom: y + h,
            width: w,
            height: h,
            toJSON: () => ({})
        });
        Object.assign(window, { innerWidth: 260, innerHeight: 220 });
        trigger.getBoundingClientRect = () => rect(110, 30, 80, 30);
        panel.getBoundingClientRect = () =>
            rect(0, 0, panel.style.width === 'max-content' ? natural : parseFloat(panel.style.width), 50);

        try {
            Object.assign(globalThis, { document, window });
            positionDropdown(trigger, panel, placement);
            expect(panel.style.width).toBe(`${width}px`);
            expect(panel.style.left).toBe(`${left}px`);
        } finally {
            Object.assign(globalThis, { document: previousDocument, window: previousWindow });
        }
    });
});
