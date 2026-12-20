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

const paths: Record<string, string> = {
    back: '<path d="M20 12H4m7-7-7 7 7 7"/>',
    sparkle:
        '<g fill="currentColor" stroke="none">        <path d="M10 2c.8 5.1 2.5 7.5 7 9-4.5 1.6-6.2 4-7 9-.9-5-2.6-7.4-7-9 4.4-1.5 6.1-3.9 7-9Z"/><path opacity=".65" d="M18.5 2q.6 3 3.5 4-2.9 1-3.5 4-.6-3-3.5-4 2.9-1 3.5-4ZM5 15q.5 2.6 3 3.5Q5.5 19.4 5 22q-.5-2.6-3-3.5Q4.5 17.6 5 15Z"/></g>',
    add: '<path fill="currentColor" stroke="none" d="M10.6 4a1.4 1.4 0 0 1 2.8 0v4.3a2.3 2.3 0 0 0 2.3 2.3H20a1.4 1.4 0 0 1 0 2.8h-4.3a2.3 2.3 0 0 0-2.3 2.3V20a1.4 1.4 0 0 1-2.8 0v-4.3a2.3 2.3 0 0 0-2.3-2.3H4a1.4 1.4 0 0 1 0-2.8h4.3a2.3 2.3 0 0 0 2.3-2.3Z"/>',
    sort: '<path d="M4 5h11M4 11h7M4 17h3M17 9v11m-4-4 4 4 4-4"/>',
    'plan-clock': '<circle cx="12" cy="12" r="9"/><path class="dial" d="M12 7v5l4 2"/>',
    'prompt-lines': '<path d="M4 4.5h12M4 14.5h10M4 19.5h14"/><path class="dial" d="M4 9.5h16"/>',
    clockline: '<circle cx="12" cy="12" r="9.5"/><path d="M12 6.5V12l4.5 2.5"/>',
    bubble: '<path d="M5.5 17.3 4 20l4-1.6c1.2.5 2.5.7 4 .7 4.5 0 8-3.1 8-7s-3.5-7-8-7-8 3.1-8 7c0 2 .6 3.6 1.5 5.2Z"/>',
    failed: '<path d="m7.5 7.5 9 9m0-9-9 9"/>',
    ok: '<path d="m5.5 12.5 4.2 4.2 8.8-9.4"/>',
    repeat: '<path d="m1.5 9 3-3 3 3m-3-3v9a3 3 0 0 0 3 3H13m9.5-3-3 3-3-3m3 3V9a3 3 0 0 0-3-3H11"/>',
    trigger: '<path d="M13.5 2 3 13a.8.8 0 0 0 .6 1.3h7L9.5 22 21 10.8a.8.8 0 0 0-.6-1.3h-8Z"/>',
    padlock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
    up: '<path d="m6 15 6-6 6 6"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    cube: '<path d="m12 2 9 5v10l-9 5-9-5V7Zm0 20V12L3 7m9 5 9-5"/>',
    'paper-plane': '<path d="m21 3-6.5 18-4-7.5L3 9.5ZM10.5 13.5 21 3"/>',
    play: '<path d="M6 4v16l14-8Z"/>',
    pen: '<path d="m15 5 4 4M4 20l4-1L21 6l-4-4L4 15Z"/>',
    sliders: '<path d="M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 4h4v4H7ZM13 10h4v4h-4ZM7 16h4v4H7Z"/>',
    'list-check': '<path d="m3 6 1.4 1.4L7 4.5M11 6h10M3 12l1.4 1.4L7 10.5M11 12h10M3 18l1.4 1.4L7 16.5M11 18h10"/>',
    trash: '<path d="M4.5 7h15m-10-2V3.8h5V5M6.5 7l.9 11.4a2 2 0 0 0 2 1.8h5.2a2 2 0 0 0 2-1.8L17.5 7m-7.3 3.5v6m3.6-6v6"/>',
    folder: '<path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    right: '<path d="m9 6 6 6-6 6"/>',
    stop: '<rect x="6" y="6" width="12" height="12"/>'
};

export function icon(name: string) {
    return `<svg class="ico flex-none size-[1em]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}
