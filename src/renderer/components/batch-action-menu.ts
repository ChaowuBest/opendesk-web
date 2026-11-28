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

const icons = {
    pick: '<path d="m5 12 4 4L19 6"/>',
    clear: '<path d="m6 6 12 12M18 6 6 18"/>',
    enable: '<path d="M18 5a9 9 0 1 1-12 0M12 2v10"/>',
    disable: '<path d="M9 5v14m6-14v14"/>',
    delete: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>'
};

interface BatchMenuConfig {
    t: (key: string, params?: Record<string, number>) => string;
    pick: { action: 'pick-all' | 'pick-vis'; hint: string; disabled?: boolean };
    count: number;
    canEnable: boolean;
    canDisable: boolean;
    canDelete?: boolean;
    scope?: string;
}

export function renderBatchActionMenu({
    t,
    pick,
    count,
    canEnable,
    canDisable,
    canDelete = true,
    scope
}: BatchMenuConfig): string {
    const scopeAttribute = scope ? ` data-batch-scope="${escapeHtml(scope)}"` : '';
    const row = (
        action: string,
        key: string,
        icon: keyof typeof icons,
        disabled = false,
        hint = t(key + 'Hint', { count })
    ) =>
        `<button type="button" class="od-dropdown-option" data-batch-action="${action}"${scopeAttribute}${disabled ? ' disabled' : ''}>
            <span class="od-dropdown-leading" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icons[icon]}</svg></span>
            <span class="od-dropdown-copy"><span class="od-dropdown-option-label">${escapeHtml(t(key))}</span><span class="od-dropdown-description">${escapeHtml(hint)}</span></span>
        </button>`;
    const pickKey = pick.action === 'pick-all' ? 'pickAll' : 'pickVisible';
    return `<div class="od-dropdown-group">${escapeHtml(t('headPick'))}</div>
        ${row(pick.action, pickKey, 'pick', pick.disabled, pick.hint)}
        ${count ? row('clear-sel', 'clear', 'clear') : ''}
        <div class="od-dropdown-group">${escapeHtml(t('headExec'))}</div>
        ${
            count
                ? row('enable-sel', 'enable', 'enable', !canEnable) +
                  row('disable-sel', 'disable', 'disable', !canDisable) +
                  (canDelete ? row('delete-sel', 'delete', 'delete') : '')
                : `<div class="od-dropdown-group">${escapeHtml(t('empty'))}</div>`
        }`;
}
