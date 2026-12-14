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

interface InspirationAppEntryOptions {
    title: string;
    open: () => void;
    dismiss: () => void;
}

export function createInspirationAppEntry(options: InspirationAppEntryOptions): HTMLButtonElement {
    const entry = document.createElement('button');
    entry.type = 'button';
    entry.className = 'sb-app-popover-item border-0 bg-transparent text-left';
    entry.setAttribute('data-inspiration-app-entry', '');
    entry.innerHTML = `<span class="sb-app-popover-icon-wrap" style="color:var(--od-text)"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6m-5 3h4M8.5 15a7 7 0 1 1 7 0c-.8.5-.9 1.5-.9 2H9.4c0-.5-.1-1.5-.9-2Z"/></svg></span>`;
    const label = document.createElement('span');
    label.className = 'sb-app-popover-label';
    label.textContent = options.title;
    entry.append(label);
    entry.addEventListener('click', () => {
        options.dismiss();
        options.open();
    });
    // Inspiration is a built-in page, not an installable application with management actions.
    entry.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
    });
    return entry;
}
