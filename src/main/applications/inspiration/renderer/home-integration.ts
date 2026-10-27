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

import { createInspirationTranslator } from '../locale/renderer.js';
import { isLocalInspirationDraft } from './launch.js';

type InspirationTranslator = (key: string, params?: Record<string, string | number>) => string;

interface InspirationRecommendation extends HTMLElement {
    setCategoryFooter(categoryId: string, footer: HTMLElement | null): void;
}

interface InspirationInput extends HTMLElement {
    attachedFilePaths?: string[];
    selectedExecutionNodeId?: string;
    selectedExecutionNodeLabel?: string;
    getCurrentText?: () => string;
    _updateNodeButton?: () => void;
    closeNodePanel?: () => void;
}

export interface InspirationHomeSubmission {
    submission: Record<string, unknown>;
    taskOptions: {
        selectedExecutionNodeId: string | null;
        localOnly?: boolean;
    };
    localOnly: boolean;
}

export interface InspirationHomeIntegration {
    sync(): void;
    prepareSubmission(detail: Record<string, unknown>): InspirationHomeSubmission;
    notifyTaskCreated(taskId: string, filePaths: string[], message?: string): void;
    dispose(): void;
}

const STYLE_ATTRIBUTE = 'data-inspiration-home-style';

function findInput(host: HTMLElement): InspirationInput | null {
    return host.querySelector<InspirationInput>('#agent-input-main');
}

function ensureHint(host: HTMLElement, t: InspirationTranslator): HTMLElement {
    const existing = host.querySelector<HTMLElement>('#hp-inspiration-local-hint');
    if (existing) return existing;
    const slot = host.querySelector<HTMLElement>('[data-inspiration-home-hint]');
    if (!slot) return host;
    const hint = document.createElement('p');
    hint.id = 'hp-inspiration-local-hint';
    hint.className = 'inspiration-home-local-hint';
    hint.setAttribute('role', 'status');
    hint.hidden = true;
    hint.textContent = t('renderer.inspiration.localOnlyHint');
    slot.replaceWith(hint);
    return hint;
}

function ensureEntry(host: HTMLElement, t: InspirationTranslator): HTMLElement | null {
    const existing = host.querySelector<HTMLElement>('#hp-inspiration-entry');
    if (existing) return existing;
    const recommendation = host.querySelector<InspirationRecommendation>('#home-recommendation');
    if (!recommendation?.setCategoryFooter) return null;
    const entry = document.createElement('button');
    entry.id = 'hp-inspiration-entry';
    entry.className = 'inspiration-home-entry';
    entry.type = 'button';
    entry.innerHTML = `<span aria-hidden="true">✦</span><span class="inspiration-home-entry-label">${t('renderer.inspiration.homeEntry')}</span><span aria-hidden="true">→</span>`;
    recommendation.setCategoryFooter('recommend', entry);
    return entry;
}

function mountStyles(host: HTMLElement): void {
    if (host.querySelector(`[${STYLE_ATTRIBUTE}]`)) return;
    const style = document.createElement('style');
    style.setAttribute(STYLE_ATTRIBUTE, '');
    style.textContent = `
        .inspiration-home-entry { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; min-height: 40px; border: 0; background: transparent; color: var(--chat-accent); font-size: var(--fs-sm, 12px); line-height: 1.5; font-family: inherit; padding: 9px 0; text-align: start; white-space: normal; cursor: pointer; }
        .inspiration-home-entry-label { min-width: 0; overflow-wrap: anywhere; }
        .inspiration-home-entry > [aria-hidden] { flex: 0 0 auto; }
        .inspiration-home-entry:hover { text-decoration: underline; }
        .inspiration-home-entry:focus-visible { outline: 2px solid var(--chat-accent); outline-offset: 3px; border-radius: 4px; }
        .inspiration-home-local-hint { color: var(--od-text-muted); font-size: 11px; margin: 5px 0 0; line-height: 1.6; }
        .inspiration-home-local-hint[hidden] { display: none; }
    `;
    host.appendChild(style);
}

function captureNode(input: InspirationInput): { id: string; label: string } {
    return {
        id: input.selectedExecutionNodeId || '',
        label: input.selectedExecutionNodeLabel || ''
    };
}

/**
 * Installs the small bridge between the home page and Inspiration.
 * Inspiration owns this bridge so its local-asset execution rule does not leak
 * into the regular homepage task flow or mutate the user's global node default.
 */
export function setupInspirationHomeIntegration(
    host: HTMLElement,
    localeSource?: Parameters<typeof createInspirationTranslator>[0]
): InspirationHomeIntegration {
    const t = createInspirationTranslator(localeSource);
    mountStyles(host);
    const entry = ensureEntry(host, t);
    const hint = ensureHint(host, t);
    const input = findInput(host);
    let previousNode: { id: string; label: string } | null = null;

    const sync = (): void => {
        const currentInput = findInput(host);
        if (!currentInput) return;
        const localOnly = isLocalInspirationDraft({
            message: currentInput.getCurrentText?.() || '',
            attachedFilePaths: currentInput.attachedFilePaths || []
        });
        if (hint !== host) hint.hidden = !localOnly;
        const nodeButton = currentInput.querySelector<HTMLButtonElement>('#agent-input-node-btn');
        if (localOnly) {
            if (!previousNode || currentInput.selectedExecutionNodeId) {
                previousNode = captureNode(currentInput);
            }
            const label = t('renderer.inspiration.localMachine');
            if (currentInput.selectedExecutionNodeId || currentInput.selectedExecutionNodeLabel !== label) {
                currentInput.selectedExecutionNodeId = '';
                currentInput.selectedExecutionNodeLabel = label;
                currentInput._updateNodeButton?.();
            }
            currentInput.setAttribute('data-inspiration-local-only', '');
            currentInput.closeNodePanel?.();
            if (nodeButton) {
                nodeButton.disabled = true;
                nodeButton.title = t('renderer.inspiration.localOnlyHint');
            }
            return;
        }

        currentInput.removeAttribute('data-inspiration-local-only');
        if (previousNode) {
            currentInput.selectedExecutionNodeId = previousNode.id;
            currentInput.selectedExecutionNodeLabel = previousNode.label;
            currentInput._updateNodeButton?.();
            previousNode = null;
        }
        if (nodeButton) {
            nodeButton.disabled = false;
            nodeButton.removeAttribute('title');
        }
    };

    const onOpen = (): void => {
        (
            window as Window & { globalControlAPI?: { openInspiration?: () => void } }
        ).globalControlAPI?.openInspiration?.();
    };
    const onDraftPrepared = (): void => sync();
    const onNodeChanged = (): void => sync();
    const onContentChanged = (): void => sync();
    entry?.addEventListener('click', onOpen);
    input?.addEventListener('inspiration-draft-prepared', onDraftPrepared);
    input?.addEventListener('execution-node-changed', onNodeChanged);
    input?.addEventListener('contentChanged', onContentChanged);
    const observer = input && typeof MutationObserver !== 'undefined' ? new MutationObserver(sync) : null;
    if (observer && input) observer.observe(input, { childList: true, subtree: true });
    sync();

    return {
        sync,
        prepareSubmission(detail) {
            const localOnly = isLocalInspirationDraft(detail);
            const submission = localOnly ? { ...detail, selectedExecutionNodeId: null } : detail;
            return {
                submission,
                localOnly,
                taskOptions: {
                    selectedExecutionNodeId: (submission.selectedExecutionNodeId as string | null | undefined) ?? null,
                    ...(localOnly ? { localOnly: true } : {})
                }
            };
        },
        notifyTaskCreated(taskId, filePaths, message) {
            findInput(host)?.dispatchEvent(
                new CustomEvent('home-task-created', {
                    detail: { taskId, filePaths, ...(message !== undefined ? { message } : {}) },
                    bubbles: true
                })
            );
        },
        dispose() {
            observer?.disconnect();
            entry?.removeEventListener('click', onOpen);
            host.querySelector<InspirationRecommendation>('#home-recommendation')?.setCategoryFooter?.(
                'recommend',
                null
            );
            input?.removeEventListener('inspiration-draft-prepared', onDraftPrepared);
            input?.removeEventListener('execution-node-changed', onNodeChanged);
            input?.removeEventListener('contentChanged', onContentChanged);
            const currentInput = findInput(host);
            if (currentInput && previousNode) {
                currentInput.selectedExecutionNodeId = previousNode.id;
                currentInput.selectedExecutionNodeLabel = previousNode.label;
                currentInput._updateNodeButton?.();
            }
            if (currentInput) {
                currentInput.removeAttribute('data-inspiration-local-only');
                const nodeButton = currentInput.querySelector<HTMLButtonElement>('#agent-input-node-btn');
                if (nodeButton) {
                    nodeButton.disabled = false;
                    nodeButton.removeAttribute('title');
                }
            }
            host.querySelector(`[${STYLE_ATTRIBUTE}]`)?.remove();
        }
    };
}
