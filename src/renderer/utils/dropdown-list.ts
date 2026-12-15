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
import { scrollMovesAnchor } from './popover-anchor-scroll.js';
import { fixedLayerOrigin, visibleViewportRect } from './window-frame.js';
import '../styles/dropdown.css';

export interface DropdownOption {
    value: string;
    label: string;
    disabled?: boolean;
    displayLabel?: string;
    annotation?: string;
    description?: string;
    group?: string;
    title?: string;
    /** Trusted markup such as an icon or color swatch. */
    leading?: string;
}

interface DropdownPanel {
    id?: string;
    className?: string;
    attributes?: string;
    hidden?: boolean;
    scrollable?: boolean;
    header?: string;
    content?: string;
    footer?: string;
}

/** Slots and attributes are caller-rendered markup. Escape interpolated data before passing it. */
export function renderDropdownPanel({
    id,
    className = '',
    attributes = '',
    hidden = true,
    scrollable = true,
    header = '',
    content = '',
    footer = ''
}: DropdownPanel): string {
    return `<div class="od-dropdown-panel${scrollable ? '' : ' od-dropdown-panel-content'}${className ? ` ${escapeHtml(className)}` : ''}"${id ? ` id="${escapeHtml(id)}"` : ''}${hidden ? ' hidden' : ''} ${attributes}>${header}${content}${footer}</div>`;
}

interface DropdownSearch {
    label: string;
    id?: string;
    className?: string;
    type?: 'search' | 'text';
}

export function renderDropdownSearch({ label, id, className, type = 'text' }: DropdownSearch): string {
    const escapedLabel = escapeHtml(label);
    return `<div class="ctx-search">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
            <circle cx="6.5" cy="6.5" r="5.25"/>
            <path d="m10.5 10.5 4 4"/>
        </svg>
        <input type="${type}"${id ? ` id="${escapeHtml(id)}"` : ''}${className ? ` class="${escapeHtml(className)}"` : ''} placeholder="${escapedLabel}" aria-label="${escapedLabel}" autocomplete="off">
    </div>`;
}

interface DropdownButton {
    attributes: string;
    value?: string;
    leading?: string;
    description?: string;
    className?: string;
}

export function renderDropdownButton({
    attributes,
    value = '',
    leading = '',
    description,
    className = ''
}: DropdownButton): string {
    const label = `<span class="od-dropdown-value">${value}</span>`;
    const text =
        description === undefined
            ? label
            : `<span class="od-dropdown-copy">${label}<span class="od-dropdown-description"${description ? '' : ' hidden'}>${escapeHtml(description)}</span></span>`;
    return `<button type="button" class="od-dropdown-control${className ? ` ${escapeHtml(className)}` : ''}" ${attributes}>
        ${leading}${text}
        <span class="od-dropdown-chevron" aria-hidden="true"></span>
    </button>`;
}

export function renderDropdownOptions(id: string, options: readonly DropdownOption[], value?: string): string {
    const groups: { label?: string; items: string[] }[] = [];
    for (const [index, option] of options.entries()) {
        if (!groups.length || groups.at(-1)?.label !== option.group) groups.push({ label: option.group, items: [] });
        const annotation = option.annotation
            ? ` <span class="od-dropdown-annotation">${escapeHtml(option.annotation)}</span>`
            : '';
        groups.at(-1)!.items.push(`<button type="button" id="${escapeHtml(id)}-${index}" class="od-dropdown-option"
            value="${escapeHtml(option.value)}" role="option" tabindex="-1" aria-selected="${option.value === value}"${option.disabled ? ' disabled aria-disabled="true"' : ''}${option.title ? ` title="${escapeHtml(option.title)}"` : ''}${option.displayLabel === undefined ? '' : ` data-display-label="${escapeHtml(option.displayLabel)}"`}>${option.leading ? `<span class="od-dropdown-leading" aria-hidden="true">${option.leading}</span>` : ''}<span class="od-dropdown-copy"><span class="od-dropdown-option-label">${escapeHtml(option.label)}${annotation}</span>${option.description ? `<span class="od-dropdown-description">${escapeHtml(option.description)}</span>` : ''}</span></button>`);
    }
    return groups
        .map(({ label, items }) =>
            label
                ? `<div role="group" aria-label="${escapeHtml(label)}"><div class="od-dropdown-group" aria-hidden="true">${escapeHtml(label)}</div>${items.join('')}</div>`
                : items.join('')
        )
        .join('');
}

export function setDropdownExpanded(control: HTMLElement, panel: HTMLElement, expanded: boolean): void {
    panel.hidden = !expanded;
    control.setAttribute('aria-expanded', String(expanded));
}

interface DropdownPlacement {
    inset?: number;
    gap?: number;
    matchTriggerWidth?: boolean;
    minWidth?: number;
    maxHeight?: number;
    fixed?: boolean;
    align?: 'start' | 'end';
}

export function positionDropdown(
    control: HTMLElement,
    panel: HTMLElement,
    { inset = 8, gap = 4, matchTriggerWidth, minWidth = 0, maxHeight, fixed, align = 'start' }: DropdownPlacement = {}
): void {
    const rect = control.getBoundingClientRect();
    const viewport = visibleViewportRect();
    const origin = fixed ? fixedLayerOrigin(panel) : { x: 0, y: 0 };
    const below = viewport.bottom - inset - rect.bottom - gap;
    const above = rect.top - gap - viewport.top - inset;
    let preferredWidth = rect.width;
    if (matchTriggerWidth === false) {
        panel.style.width = 'max-content';
        preferredWidth = panel.getBoundingClientRect().width;
    }
    const availableWidth = Math.max(0, viewport.right - viewport.left - 2 * inset);
    const width = Math.min(Math.max(preferredWidth, matchTriggerWidth === true ? 0 : minWidth), availableWidth);
    const rightAligned =
        (align === 'end') !== (control.ownerDocument.defaultView?.getComputedStyle?.(control)?.direction === 'rtl');
    const left = rightAligned ? rect.right - width : rect.left;
    panel.style.width = `${width}px`;
    panel.style.left = `${Math.max(viewport.left + inset, Math.min(left, viewport.right - inset - width)) - origin.x}px`;
    const availableHeight = Math.max(0, below, above);
    panel.style.setProperty('--od-dropdown-available-height', `${availableHeight}px`);
    if (maxHeight !== undefined) panel.style.maxHeight = `${Math.min(maxHeight, availableHeight)}px`;
    const height = panel.getBoundingClientRect().height;
    const top = height <= below || below >= above ? rect.bottom + gap : rect.top - gap - height;
    panel.style.top = `${Math.max(viewport.top + inset, Math.min(top, viewport.bottom - inset - height)) - origin.y}px`;
}

export function bindDropdownList(
    control: HTMLButtonElement | HTMLInputElement,
    panel: HTMLElement,
    onChoose: (option: HTMLButtonElement) => void,
    placement?: DropdownPlacement,
    search?: HTMLInputElement
) {
    const view = panel.ownerDocument.defaultView!;
    const supportsPopover = typeof panel.showPopover === 'function';
    const focus = search ?? control;
    const scroll = search ? panel.querySelector<HTMLElement>('.od-dropdown-results')! : panel;
    const options = () =>
        Array.from(panel.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled):not([hidden])'));
    let active: HTMLButtonElement | undefined;
    let viewportListeners: AbortController | undefined;
    let anchorObserver: ResizeObserver | undefined;

    function setActive(option?: HTMLButtonElement) {
        active?.removeAttribute('data-active');
        active = option;
        if (!option) {
            focus.removeAttribute('aria-activedescendant');
            return;
        }
        option.setAttribute('data-active', '');
        focus.setAttribute('aria-activedescendant', option.id);
        // Keep the form's scroll position when navigating a long list.
        if (option.offsetTop < scroll.scrollTop) scroll.scrollTop = option.offsetTop;
        const bottom = option.offsetTop + option.offsetHeight;
        if (bottom > scroll.scrollTop + scroll.clientHeight) scroll.scrollTop = bottom - scroll.clientHeight;
    }

    function close() {
        if (!panel.hidden && supportsPopover && panel.matches(':popover-open')) panel.hidePopover();
        setDropdownExpanded(control, panel, false);
        search?.setAttribute('aria-expanded', 'false');
        setActive();
        viewportListeners?.abort();
        viewportListeners = undefined;
        anchorObserver?.disconnect();
        anchorObserver = undefined;
    }

    function position() {
        const rect = control.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) {
            close();
            return;
        }
        positionDropdown(control, panel, { ...placement, fixed: !supportsPopover });
    }

    function open() {
        if (control.disabled || (!search && !options().length)) {
            close();
            return false;
        }
        setDropdownExpanded(control, panel, true);
        search?.setAttribute('aria-expanded', 'true');
        if (panel.isConnected && view?.innerWidth > 0) {
            if (supportsPopover && !panel.matches(':popover-open')) panel.showPopover();
            position();
            if (!panel.hidden && !viewportListeners) {
                viewportListeners = new AbortController();
                const signal = viewportListeners.signal;
                view.addEventListener('resize', position, { signal });
                const closeIfOutside = (event: Event) => {
                    const path = event.composedPath();
                    if (!path.includes(control) && !path.includes(panel)) close();
                };
                // 只有会移动锚点的滚动才关闭：聊天记录/工具输出等无关容器的自动滚动不应关掉面板。
                const closeIfAnchorMoved = (event: Event) => {
                    const path = event.composedPath();
                    if (!path.includes(panel) && scrollMovesAnchor(event, control)) close();
                };
                const root = control.getRootNode();
                view.addEventListener('scroll', closeIfAnchorMoved, { capture: true, signal });
                if (root !== control.ownerDocument) {
                    root.addEventListener('scroll', closeIfAnchorMoved, { capture: true, signal });
                }
                if (typeof ResizeObserver !== 'undefined') {
                    anchorObserver = new ResizeObserver(position);
                    anchorObserver.observe(control);
                }
                if (!supportsPopover) {
                    panel.ownerDocument.addEventListener('pointerdown', closeIfOutside, { capture: true, signal });
                }
            }
        }
        return !panel.hidden;
    }

    function move(step: number) {
        const items = options();
        if (!items.length) return;
        const index = active ? items.indexOf(active) : -1;
        setActive(items[(index < 0 ? (step > 0 ? 0 : items.length - 1) : index + step + items.length) % items.length]);
    }

    if (supportsPopover) panel.setAttribute('popover', 'auto');
    else panel.setAttribute('data-dropdown-inline', '');
    panel.addEventListener('toggle', () => {
        // Native light dismissal can close the top-layer element without a focus change.
        if (!panel.hidden && supportsPopover && !panel.matches(':popover-open')) close();
    });
    panel.addEventListener('mousedown', (event) => {
        if ((event.target as Element).closest('[role="option"]')) event.preventDefault();
    });
    panel.addEventListener('click', (event) => {
        const option = (event.target as Element).closest<HTMLButtonElement>('[role="option"]');
        if (option && !option.disabled && !option.hidden && !panel.hidden) onChoose(option);
    });
    const onBlur = (event: Event) => {
        const next = (event as FocusEvent).relatedTarget;
        if (!search || (next !== control && next !== search)) close();
    };
    control.addEventListener('blur', onBlur);
    search?.addEventListener('blur', onBlur);

    return { open, close, options, move, setActive, active: () => active, isOpen: () => !panel.hidden };
}
