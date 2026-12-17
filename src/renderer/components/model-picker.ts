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

import { labelForStoredReasoningEffort } from '../../common/reasoning-effort.js';
import { escapeHtml } from '../../common/utils/escape.js';
import { positionDropdown, renderDropdownPanel, renderDropdownSearch } from '../utils/dropdown-list.js';
import { getEffortIconSVG, getModelIconTile } from '../utils/model-picker-icons.js';
import { scrollMovesAnchor } from '../utils/popover-anchor-scroll.js';
import { fixedLayerOrigin, visibleViewportRect } from '../utils/window-frame.js';

export interface ModelPickerValue {
    model: string;
    effort: string;
}

export interface ModelPickerOption {
    value: string;
    label: string;
    modelName?: string;
    providerName?: string;
    description?: string;
    badge?: string;
    vision?: boolean;
    efforts: readonly string[];
    defaultEffort?: string;
}

interface ModelPickerConfig {
    id: string;
    mount: HTMLElement;
    trigger: HTMLButtonElement;
    getModels: () => readonly ModelPickerOption[];
    getValue: () => ModelPickerValue;
    onChange: (value: ModelPickerValue) => void;
    t: (key: string) => string;
    effortMenuWidth?: number;
    selectDefaultOnClick?: boolean;
    onOpen?: () => void;
    focusAfterEscape?: () => void;
}

const optionSelector = '[data-model-alias]';
const effortSelector = '[data-effort-value]';
const submenuGap = 4;
const checkmark = '<span class="od-dropdown-checkmark" aria-hidden="true"></span>';
const chevron = (direction: 'right' | 'left') =>
    `<span class="od-dropdown-chevron" data-direction="${direction}" aria-hidden="true"></span>`;

export function bindModelPicker({
    id,
    mount,
    trigger,
    getModels,
    getValue,
    onChange,
    t,
    effortMenuWidth = 180,
    selectDefaultOnClick = false,
    onOpen,
    focusAfterEscape
}: ModelPickerConfig) {
    const panelId = `${id}-panel`;
    const effortId = `${id}-effort-submenu`;
    const searchLabel = t('model.picker.search');
    mount.insertAdjacentHTML(
        'beforeend',
        renderDropdownPanel({
            id: panelId,
            className: 'ctx-menu od-model-picker-panel',
            scrollable: false,
            attributes: `role="dialog" aria-label="${escapeHtml(searchLabel)}"`,
            header: renderDropdownSearch({ label: searchLabel, type: 'search' }),
            content: '<div class="ctx-menu-list"></div>'
        }) +
            renderDropdownPanel({
                id: effortId,
                className: 'ctx-menu od-model-picker-panel od-model-picker-efforts',
                scrollable: false,
                attributes: `role="dialog" aria-label="${escapeHtml(t('model.picker.effort'))}"`,
                header: `<button class="ctx-item od-model-picker-back" type="button" hidden>${chevron('left')}${escapeHtml(t('model.picker.back'))}</button>`,
                content: `<div class="ctx-menu-list" role="radiogroup" aria-label="${escapeHtml(t('model.picker.effort'))}"></div>`
            })
    );
    const panel = mount.querySelector<HTMLElement>(`#${panelId}`)!;
    const submenu = mount.querySelector<HTMLElement>(`#${effortId}`)!;
    const search = panel.querySelector<HTMLInputElement>('input')!;
    search.id = `${id}-search`;
    const list = panel.querySelector<HTMLElement>('.ctx-menu-list')!;
    list.id = `${id}-list`;
    const efforts = submenu.querySelector<HTMLElement>('.ctx-menu-list')!;
    efforts.id = `${id}-effort-list`;
    const back = submenu.querySelector<HTMLButtonElement>('.od-model-picker-back')!;
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-controls', panelId);
    trigger.setAttribute('aria-expanded', 'false');

    const owner = trigger.ownerDocument;
    const view = owner.defaultView!;
    const root = mount.getRootNode() as Document | ShadowRoot;
    let options = new Map<string, ModelPickerOption>();
    let open = false;
    let previewRow: HTMLButtonElement | null = null;
    let panelRect: DOMRect | null = null;
    let compact = false;

    function positionPanel() {
        const viewport = visibleViewportRect();
        panel.style.minWidth = `${Math.max(0, Math.min(200, viewport.right - viewport.left - 16))}px`;
        positionDropdown(trigger, panel, { matchTriggerWidth: false, minWidth: 200, maxHeight: 312, fixed: true });
        panelRect = panel.getBoundingClientRect();
        const sideSpace = effortMenuWidth + submenuGap;
        compact = panelRect.right + sideSpace > viewport.right - 8 && panelRect.left - sideSpace < viewport.left + 8;
    }

    function positionEfforts(row: HTMLElement) {
        if (!panelRect) return;
        const viewport = visibleViewportRect();
        const origin = fixedLayerOrigin(submenu);
        const preferredWidth = compact ? Math.max(effortMenuWidth, panelRect.width) : effortMenuWidth;
        const width = Math.min(preferredWidth, viewport.right - viewport.left - 16);
        submenu.style.width = `${Math.max(0, width)}px`;
        submenu.style.maxHeight = `${Math.max(0, viewport.bottom - viewport.top - 16)}px`;
        const sideOffset = width + submenuGap;
        const opensLeft = !compact && panelRect.right + sideOffset > viewport.right - 8;
        const left = compact ? panelRect.left : opensLeft ? panelRect.left - sideOffset : panelRect.right + submenuGap;
        const top = compact ? panelRect.top : row.getBoundingClientRect().top;
        const height = submenu.getBoundingClientRect().height;
        submenu.classList.toggle('opens-left', opensLeft);
        submenu.style.left = `${Math.max(viewport.left + 8, Math.min(left, viewport.right - width - 8)) - origin.x}px`;
        submenu.style.top = `${Math.max(viewport.top + 8, Math.min(top, viewport.bottom - height - 8)) - origin.y}px`;
    }

    function showEfforts(row: HTMLButtonElement) {
        const model = options.get(row.dataset.modelAlias!);
        if (!open || !model) return;
        previewRow?.classList.remove('hovered');
        previewRow?.setAttribute('aria-expanded', 'false');
        previewRow = row;
        row.classList.add('hovered');
        row.setAttribute('aria-expanded', 'true');
        const value = getValue();
        efforts.innerHTML = model.efforts
            .map((effort) => {
                const selected = value.model === model.value && value.effort === effort;
                return `<button class="ctx-item${selected ? ' active' : ''}" type="button" role="radio" aria-checked="${selected}" data-effort-value="${escapeHtml(effort)}">
                ${getEffortIconSVG(effort)}<span class="ctx-label">${escapeHtml(labelForStoredReasoningEffort(effort, t))}</span>${selected ? checkmark : ''}
            </button>`;
            })
            .join('');
        back.hidden = !compact;
        panel.hidden = compact;
        submenu.hidden = false;
        positionEfforts(row);
    }

    function refresh() {
        const active = root.activeElement as HTMLElement | null;
        const activeModel = active?.dataset.modelAlias;
        const activeEffort = active?.dataset.effortValue;
        const previewModel = previewRow?.dataset.modelAlias;
        const query = search.value.trim().toLowerCase();
        const models = getModels();
        options = new Map(models.map((model) => [model.value, model]));
        const value = getValue();
        const matching = models.filter((model) =>
            [model.label, model.value, model.modelName, model.providerName].some((part) =>
                part?.toLowerCase().includes(query)
            )
        );
        list.innerHTML =
            matching
                .map((model) => {
                    const selected = value.model === model.value;
                    const label = escapeHtml(model.label);
                    return `<button class="ctx-item od-model-picker-option${selected ? ' active' : ''}" type="button"
                data-model-alias="${escapeHtml(model.value)}" aria-haspopup="dialog" aria-controls="${escapeHtml(effortId)}" aria-expanded="false"
                ${selected ? 'aria-current="true"' : ''}
                ${model.description ? `title="${escapeHtml(model.description)}"` : ''}>
                ${getModelIconTile(model.vision === true)}<span class="ctx-label">${label}</span>${selected ? checkmark : ''}<span class="od-model-picker-spacer" aria-hidden="true"></span>
                ${model.vision ? `<span class="ctx-badge blue">${escapeHtml(t('model.vision'))}</span>` : ''}
                ${model.badge ? `<span class="ctx-badge">${escapeHtml(model.badge)}</span>` : ''}
                <span class="od-model-picker-expand" title="${escapeHtml(t('model.picker.effort'))}">${chevron('right')}</span>
            </button>`;
                })
                .join('') || `<div class="ctx-empty" role="status">${escapeHtml(t('model.picker.empty'))}</div>`;
        if (!open) return;
        panel.hidden = false;
        positionPanel();
        const rows = Array.from(list.querySelectorAll<HTMLButtonElement>(optionSelector));
        const next = rows.find((row) => row.dataset.modelAlias === previewModel);
        previewRow = null;
        submenu.hidden = true;
        if (next) showEfforts(next);
        if (activeEffort !== undefined) {
            const buttons = Array.from(efforts.querySelectorAll<HTMLButtonElement>(effortSelector));
            (next
                ? (buttons.find((button) => button.dataset.effortValue === activeEffort) ?? buttons[0])
                : search
            )?.focus();
        } else if (activeModel !== undefined) {
            (rows.find((row) => row.dataset.modelAlias === activeModel) ?? search).focus();
        }
    }

    function close(focus = false) {
        if (!open) return;
        open = false;
        panel.hidden = submenu.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
        previewRow = null;
        if (focus) trigger.focus();
    }

    function toggle(event: MouseEvent) {
        event.stopPropagation();
        if (open) {
            close();
            return;
        }
        onOpen?.();
        open = true;
        search.value = '';
        trigger.setAttribute('aria-expanded', 'true');
        refresh();
        search.focus();
    }

    function choose(model: ModelPickerOption, effort: string) {
        close(true);
        onChange({ model: model.value, effort });
    }

    function defaultEffortOf(model: ModelPickerOption) {
        return model.defaultEffort && model.efforts.includes(model.defaultEffort) ? model.defaultEffort : '';
    }

    function activateModel(event: Event) {
        const row = (event.target as Element).closest<HTMLButtonElement>(optionSelector);
        const model = row && options.get(row.dataset.modelAlias!);
        if (!row || !model) return;
        if (!selectDefaultOnClick || (event.target as Element).closest('.od-model-picker-expand')) {
            showEfforts(row);
            efforts.querySelector<HTMLButtonElement>(effortSelector)?.focus();
            return;
        }
        // 点当前模型时保留已选档位，避免误触把用户的档位静默降级成默认档位。
        const current = getValue();
        const keepEffort = current.model === model.value && model.efforts.includes(current.effort);
        choose(model, keepEffort ? current.effort : defaultEffortOf(model));
    }

    function preview(event: Event) {
        const row = (event.target as Element).closest<HTMLButtonElement>(optionSelector);
        if (row && row !== previewRow && !compact) showEfforts(row);
    }

    function activateEffort(event: Event) {
        const button = (event.target as Element).closest<HTMLButtonElement>(effortSelector);
        const model = previewRow && options.get(previewRow.dataset.modelAlias!);
        if (button && model) choose(model, button.dataset.effortValue!);
    }

    function returnToModels() {
        const row = previewRow;
        panel.hidden = false;
        submenu.hidden = true;
        previewRow = null;
        row?.classList.remove('hovered');
        row?.setAttribute('aria-expanded', 'false');
        row?.focus();
    }

    function filter() {
        previewRow = null;
        refresh();
    }

    function outsideClick(event: MouseEvent) {
        const path = event.composedPath();
        if (!path.includes(trigger) && !path.includes(panel) && !path.includes(submenu)) close();
    }

    function scrolled(event: Event) {
        if (!open) return;
        const path = event.composedPath();
        if (path.includes(panel) || path.includes(submenu)) {
            if (previewRow && !submenu.hidden) positionEfforts(previewRow);
        } else if (scrollMovesAnchor(event, trigger)) {
            // 只有锚点自身或其滚动祖先被滚动时才可能移动菜单；聊天和工具输出自动滚动不关闭菜单。
            close();
        }
    }

    function keydown(event: KeyboardEvent) {
        if (!open || event.isComposing) return;
        const target = event.target as HTMLElement;
        const onEfforts = submenu.contains(target);
        const row = target.closest<HTMLButtonElement>(optionSelector);
        if (event.key === 'Escape') {
            close(!focusAfterEscape);
            focusAfterEscape?.();
        } else if (event.key === 'Tab') {
            close();
            return;
        } else if (event.key === 'ArrowRight' && row) {
            showEfforts(row);
            efforts.querySelector<HTMLButtonElement>(effortSelector)?.focus();
        } else if (event.key === 'ArrowLeft' && onEfforts) {
            returnToModels();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const buttons = Array.from((onEfforts ? efforts : list).querySelectorAll<HTMLButtonElement>('button'));
            const index = buttons.indexOf(target as HTMLButtonElement);
            const delta = event.key === 'ArrowDown' ? 1 : -1;
            buttons[
                index < 0 ? (delta === 1 ? 0 : buttons.length - 1) : (index + delta + buttons.length) % buttons.length
            ]?.focus();
        } else {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
    }

    const resize = () => close();
    trigger.addEventListener('click', toggle);
    for (const element of [trigger, panel, submenu]) element.addEventListener('keydown', keydown);
    search.addEventListener('input', filter);
    list.addEventListener('click', activateModel);
    list.addEventListener('mouseover', preview);
    list.addEventListener('focusin', preview);
    efforts.addEventListener('click', activateEffort);
    back.addEventListener('click', returnToModels);
    owner.addEventListener('click', outsideClick, true);
    owner.addEventListener('scroll', scrolled, true);
    if (root !== owner) root.addEventListener('scroll', scrolled, true);
    view.addEventListener('resize', resize);
    refresh();

    return {
        get isOpen() {
            return open;
        },
        close,
        refresh,
        destroy() {
            close();
            trigger.removeEventListener('click', toggle);
            trigger.removeEventListener('keydown', keydown);
            owner.removeEventListener('click', outsideClick, true);
            owner.removeEventListener('scroll', scrolled, true);
            if (root !== owner) root.removeEventListener('scroll', scrolled, true);
            view.removeEventListener('resize', resize);
            panel.remove();
            submenu.remove();
        }
    };
}
