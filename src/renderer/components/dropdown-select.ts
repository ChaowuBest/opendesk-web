/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of MulanPSL2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { escapeHtml } from '../../common/utils/escape.js';
import {
    bindDropdownList,
    renderDropdownButton,
    renderDropdownOptions,
    renderDropdownPanel,
    renderDropdownSearch,
    type DropdownOption
} from '../utils/dropdown-list.js';

interface DropdownSelectConfig {
    id: string;
    labelId?: string;
    label?: string;
    value: string;
    options: readonly DropdownOption[];
    disabled?: boolean;
    compact?: boolean;
    placeholder?: string;
    showLeading?: boolean;
    showDescription?: boolean;
    search?: { label: string; empty: string };
    triggerClass?: string;
    /** Omit to match the trigger with an optional minimum. Use false to size to the options. */
    matchTriggerWidth?: boolean;
    minPanelWidth?: number;
    panelAlign?: 'start' | 'end';
    /** CSS color or theme token for the trigger. Defaults to transparent. */
    triggerBackground?: string;
    attributes?: string;
    style?: string;
}

const boundSelects = new WeakMap<HTMLButtonElement, ReturnType<typeof bindSelect>>();

export function renderDropdownSelect({
    id,
    labelId,
    label = '',
    value,
    options,
    disabled,
    compact,
    placeholder,
    showLeading,
    showDescription,
    search,
    triggerClass,
    matchTriggerWidth,
    minPanelWidth,
    panelAlign,
    triggerBackground,
    attributes = '',
    style
}: DropdownSelectConfig): string {
    const panelId = `${id}-options`;
    const accessibleName = labelId ? `aria-labelledby="${escapeHtml(labelId)}"` : `aria-label="${escapeHtml(label)}"`;
    const selected = options.find((option) => option.value === value);
    const displayedLabel =
        selected?.displayLabel ??
        selected?.label ??
        placeholder ??
        options.find((option) => option.value === '')?.label ??
        '';
    const wrapperStyle = [style, triggerBackground && `--od-dropdown-control-bg: ${triggerBackground}`]
        .filter(Boolean)
        .join('; ');
    const rows = renderDropdownOptions(panelId, options, selected?.value);
    return `<div class="od-dropdown${compact ? ' od-dropdown-compact' : ''}" data-od-select${wrapperStyle ? ` style="${escapeHtml(wrapperStyle)}"` : ''}>
        ${renderDropdownButton({
            className: triggerClass,
            attributes: `id="${escapeHtml(id)}" ${search ? 'aria-haspopup="dialog"' : 'role="combobox"'} value="${escapeHtml(selected?.value ?? '')}" ${accessibleName}
            aria-expanded="false" aria-controls="${escapeHtml(panelId)}"
            ${disabled ? ' data-od-disabled' : ''}${placeholder === undefined ? '' : ` data-od-placeholder="${escapeHtml(placeholder)}"`}
            ${disabled || options.every((option) => option.disabled) ? ' disabled' : ''} ${attributes}`,
            value: escapeHtml(displayedLabel),
            leading: showLeading
                ? `<span class="od-dropdown-leading" aria-hidden="true">${selected?.leading ?? ''}</span>`
                : '',
            description: showDescription ? (selected?.description ?? '') : undefined
        })}
        ${renderDropdownPanel({
            id: panelId,
            className: search ? 'od-dropdown-searchable' : '',
            attributes: `role="${search ? 'dialog' : 'listbox'}" ${accessibleName}${matchTriggerWidth === undefined ? '' : ` data-match-trigger-width="${matchTriggerWidth}"`}${minPanelWidth && Number.isFinite(minPanelWidth) ? ` data-min-width="${Math.max(0, minPanelWidth)}"` : ''}${panelAlign === 'end' ? ' data-align-end' : ''}`,
            header: search ? renderDropdownSearch({ label: search.label, type: 'search' }) : undefined,
            content: search
                ? `<div id="${escapeHtml(panelId)}-list" class="od-dropdown-results" role="listbox" ${accessibleName}>${rows}</div>
                   <div class="od-dropdown-group" role="status" hidden>${escapeHtml(search.empty)}</div>`
                : rows
        })}
    </div>`;
}

export function bindDropdownSelects(root: ParentNode): void {
    for (const select of root.querySelectorAll<HTMLElement>('[data-od-select]')) {
        const trigger = select.querySelector<HTMLButtonElement>('.od-dropdown-control')!;
        if (boundSelects.has(trigger)) continue;
        boundSelects.set(trigger, bindSelect(trigger, select.querySelector<HTMLElement>('.od-dropdown-panel')!));
    }
}

export function updateDropdownSelect(
    trigger: HTMLButtonElement,
    value: string,
    options?: readonly DropdownOption[],
    disabled?: boolean
): void {
    boundSelects.get(trigger)?.update(value, options, disabled);
}

export function closeDropdownSelect(trigger: HTMLButtonElement | null): void {
    if (trigger) boundSelects.get(trigger)?.close();
}

function bindSelect(trigger: HTMLButtonElement, panel: HTMLElement) {
    const valueLabel = trigger.querySelector<HTMLElement>('.od-dropdown-value')!;
    const leading = trigger.querySelector<HTMLElement>('.od-dropdown-leading');
    const description = trigger.querySelector<HTMLElement>('.od-dropdown-description');
    const searchInput = panel.querySelector<HTMLInputElement>('input');
    const body = panel.querySelector<HTMLElement>('.od-dropdown-results') ?? panel;
    const empty = panel.querySelector<HTMLElement>('[role="status"]');
    const EventClass = trigger.ownerDocument.defaultView!.Event;
    const matchTriggerWidth = panel.getAttribute('data-match-trigger-width');
    const optionValue = (option: HTMLButtonElement) => option.getAttribute('value')!;
    const optionLabel = (option?: HTMLButtonElement) =>
        option?.getAttribute('data-display-label') ?? option?.querySelector('.od-dropdown-option-label')?.textContent;

    function setSelected(option?: HTMLButtonElement, fallback?: HTMLButtonElement) {
        panel.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false');
        option?.setAttribute('aria-selected', 'true');
        trigger.setAttribute('value', option ? optionValue(option) : '');
        valueLabel.textContent =
            optionLabel(option) ?? trigger.getAttribute('data-od-placeholder') ?? optionLabel(fallback) ?? '';
        if (leading) {
            const decoration = option?.querySelector('.od-dropdown-leading');
            leading.replaceChildren(...Array.from(decoration?.childNodes ?? [], (child) => child.cloneNode(true)));
        }
        if (description) {
            description.textContent = option?.querySelector('.od-dropdown-description')?.textContent ?? '';
            description.hidden = !description.textContent;
        }
    }

    const list = bindDropdownList(
        trigger,
        panel,
        (option) => {
            list.close();
            if (searchInput) trigger.focus();
            if (option.getAttribute('aria-selected') === 'true') return;
            setSelected(option);
            trigger.dispatchEvent(new EventClass('input', { bubbles: true }));
            trigger.dispatchEvent(new EventClass('change', { bubbles: true }));
        },
        {
            matchTriggerWidth: matchTriggerWidth === null ? undefined : matchTriggerWidth === 'true',
            minWidth: Number(panel.dataset.minWidth) || 0,
            align: panel.hasAttribute('data-align-end') ? 'end' : 'start'
        },
        searchInput ?? undefined
    );

    let search = '';
    let lastKeyTime = 0;

    function open(fallback = 0) {
        search = '';
        lastKeyTime = 0;
        if (searchInput) {
            searchInput.value = '';
            filter();
        }
        if (!list.open()) return;
        const options = list.options();
        list.setActive(
            options.find((option) => option.getAttribute('aria-selected') === 'true') ?? options.at(fallback)
        );
        searchInput?.focus();
        trigger.dispatchEvent(new EventClass('dropdown-open', { bubbles: true }));
    }

    function filter() {
        if (!searchInput || !empty) return;
        const query = searchInput.value.trim().toLocaleLowerCase();
        const items = Array.from(body.querySelectorAll<HTMLButtonElement>('[role="option"]'));
        for (const item of items) {
            item.hidden = !item.querySelector('.od-dropdown-option-label')?.textContent?.toLocaleLowerCase().includes(query);
        }
        empty.hidden = items.some((item) => !item.hidden);
        list.setActive(list.options().find((option) => option.getAttribute('aria-selected') === 'true') ?? list.options()[0]);
    }

    searchInput?.setAttribute('role', 'combobox');
    searchInput?.setAttribute('aria-controls', body.id);
    searchInput?.addEventListener('input', filter);
    searchInput?.addEventListener('keydown', (event) => {
        if (event.isComposing) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') list.move(event.key === 'ArrowDown' ? 1 : -1);
        else if (event.key === 'Enter') list.active()?.click();
        else if (event.key === 'Escape') {
            list.close();
            trigger.focus();
        } else return;
        event.preventDefault();
        event.stopPropagation();
    });

    trigger.addEventListener('click', (event) => {
        event.preventDefault();
        if (list.isOpen()) list.close();
        else open();
    });

    trigger.addEventListener('keydown', (event) => {
        if (trigger.disabled || event.isComposing) return;
        const { key } = event;
        if (key === 'Tab') {
            list.close();
            return;
        }
        if (key === 'ArrowDown' || key === 'ArrowUp') {
            const down = key === 'ArrowDown';
            if (list.isOpen()) list.move(down ? 1 : -1);
            else open(down ? 0 : -1);
        } else if (list.isOpen() && (key === 'Home' || key === 'End')) {
            list.setActive(list.options().at(key === 'Home' ? 0 : -1));
        } else if (list.isOpen() && (key === 'Enter' || key === ' ')) {
            list.active()?.click();
        } else if (list.isOpen() && key === 'Escape') {
            list.close();
        } else if (!searchInput && key.length === 1 && key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
            if (!list.isOpen()) open();
            const now = Date.now();
            const character = key.toLocaleLowerCase();
            search = now - lastKeyTime < 600 ? search + character : character;
            lastKeyTime = now;
            const options = list.options();
            const current = options.findIndex((option) => option === list.active());
            const ordered = [...options.slice(current + 1), ...options.slice(0, current + 1)];
            const match = ordered.find((option) =>
                option.querySelector('.od-dropdown-option-label')?.textContent?.toLocaleLowerCase().startsWith(search)
            );
            if (match) list.setActive(match);
        } else {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
    });

    return {
        close: list.close,
        update(value: string, options?: readonly DropdownOption[], disabled?: boolean) {
            const active = list.active();
            if (disabled !== undefined) trigger.toggleAttribute('data-od-disabled', disabled);
            if (options) {
                list.setActive();
                body.innerHTML = renderDropdownOptions(panel.id, options);
            }
            if (options || disabled !== undefined) {
                trigger.disabled = trigger.hasAttribute('data-od-disabled') || !body.querySelector('[role="option"]:not(:disabled)');
            }
            const items = Array.from(panel.querySelectorAll<HTMLButtonElement>('[role="option"]'));
            const selected = items.find((item) => optionValue(item) === value);
            setSelected(
                selected,
                items.find((item) => optionValue(item) === '')
            );
            if (options) filter();
            if (list.isOpen() && list.open()) {
                const visible = list.options();
                list.setActive(
                    visible.find((item) => active && optionValue(item) === optionValue(active)) ??
                        visible.find((item) => item === selected) ??
                        visible[0]
                );
            }
        }
    };
}
