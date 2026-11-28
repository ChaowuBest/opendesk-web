/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { bindDropdownList, renderDropdownOptions } from './dropdown-list.js';

interface ModelSelectOptions {
    input: HTMLInputElement;
    suggestions: HTMLElement;
    toggle: HTMLButtonElement;
    loading: HTMLElement;
    error: HTMLElement;
    t: (key: string, params?: Record<string, string | number>) => string;
}

export function createModelSelect({ input, suggestions, toggle, loading, error, t }: ModelSelectOptions) {
    let generation = 0;
    let names: string[] = [];
    const list = bindDropdownList(input, suggestions, (option) => {
        input.value = option.getAttribute('value')!;
        const EventClass = input.ownerDocument.defaultView!.Event;
        input.dispatchEvent(new EventClass('input', { bubbles: true }));
        input.dispatchEvent(new EventClass('change', { bubbles: true }));
        list.close();
    });

    const show = (all = false) => {
        const query = all ? '' : input.value.trim().toLowerCase();
        const options = names
            .filter((name) => name.toLowerCase().includes(query))
            .map((name) => ({
                value: name,
                label: name
            }));
        list.setActive();
        suggestions.innerHTML = renderDropdownOptions(suggestions.id, options, input.value);
        list.open();
    };
    input.addEventListener('input', () => show());
    input.addEventListener('focus', () => show());
    input.addEventListener('click', () => show());
    toggle.addEventListener('mousedown', (event) => event.preventDefault());
    toggle.addEventListener('click', (event) => {
        event.preventDefault();
        const wasOpen = list.isOpen();
        input.focus();
        if (wasOpen) list.close();
        else show(true);
    });
    input.addEventListener('keydown', (event) => {
        if (event.isComposing) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (!list.isOpen()) show();
            if (!list.isOpen()) return;
            list.move(event.key === 'ArrowDown' ? 1 : -1);
        } else if (event.key === 'Enter' && list.isOpen() && list.active()) {
            list.active()?.click();
        } else if (event.key === 'Escape' && list.isOpen()) {
            list.close();
        } else {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
    });
    const reset = (placeholder = 'config.model.discovery.select') => {
        generation++;
        names = [];
        suggestions.replaceChildren();
        toggle.disabled = true;
        list.close();
        input.placeholder = t(placeholder);
        input.setAttribute('aria-busy', 'false');
        loading.hidden = true;
        error.hidden = true;
        error.textContent = '';
    };
    reset();
    return {
        reset,
        async load(fetchNames: () => Promise<string[]>): Promise<void> {
            reset();
            const request = generation;
            input.setAttribute('aria-busy', 'true');
            loading.hidden = false;
            try {
                const result = await fetchNames();
                if (request !== generation) return;
                names = [...new Set(result)].sort();
                if (names.length === 0) throw new Error('MODEL_LIST_EMPTY');
                // Discovery only supplies suggestions; it must never replace a user's draft or saved name.
                toggle.disabled = false;
                if (input.ownerDocument.activeElement === input) show();
            } catch (cause) {
                if (request !== generation) return;
                const message = cause instanceof Error ? cause.message : '';
                const status = message.match(/^MODEL_LIST_HTTP_(\d+)$/)?.[1];
                // Local request errors and nonstandard responses cannot reliably identify the cause.
                error.textContent = t(
                    status ? 'config.model.discovery.httpError' : 'config.model.discovery.serverError',
                    status ? { status } : undefined
                );
                error.hidden = false;
            } finally {
                if (request === generation) {
                    loading.hidden = true;
                    input.setAttribute('aria-busy', 'false');
                }
            }
        }
    };
}
