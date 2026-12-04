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

import { escapeHtml } from '../../common/utils/escape.js';

export const PANEL_FULLSCREEN_BUTTON = '[data-panel-fullscreen-toggle]';
export const PANEL_FULLSCREEN_CHANGE_EVENT = 'panel-fullscreen-change';

function fullscreenLabel(fullscreen: boolean, translate: (key: string) => string): string {
    return translate(fullscreen ? 'renderer.panelFullscreen.exit' : 'renderer.panelFullscreen.enter');
}

export function renderPanelFullscreenButton(
    className: string,
    fullscreen: boolean,
    translate: (key: string) => string
): string {
    const label = escapeHtml(fullscreenLabel(fullscreen, translate));
    return `<button type="button" class="${className}" data-panel-fullscreen-toggle title="${label}" aria-label="${label}">
        <i class="fas ${fullscreen ? 'fa-compress' : 'fa-expand'}" aria-hidden="true"></i>
    </button>`;
}

export function updatePanelFullscreenButton(
    button: HTMLButtonElement,
    fullscreen: boolean,
    translate: (key: string) => string
): void {
    const label = fullscreenLabel(fullscreen, translate);
    button.title = label;
    button.setAttribute('aria-label', label);
    const icon = button.querySelector('i');
    icon?.classList.toggle('fa-expand', !fullscreen);
    icon?.classList.toggle('fa-compress', fullscreen);
}
