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

import { createOverlay, ensureOverlayStyles } from './overlay.js';
import './taskSearchDialog.css';
import {
    compactSearchText,
    compileTaskSearch,
    normalizeSearchText,
    TASK_SEARCH_MAX_QUERY,
    TASK_SEARCH_MAX_WILDCARD_GAP,
    TASK_SEARCH_PAGE_SIZE,
    TASK_SEARCH_MAX_RESULTS,
    type TaskSearchHit,
    type TaskSearchResponse
} from '../../common/task-search.js';
import { getTaskActivityTimestamp, type SidebarTask } from '../sidebarTaskGroups.js';

/**
 * 打开后忽略遮罩点击的保护期，需覆盖系统双击间隔：
 * 双击搜索框时第二次点击会被 modal 拦截落在刚打开浮层的遮罩上，
 * 不加保护会让浮层闪开即关。
 */
const BACKDROP_GUARD_MS = 400;

interface Options {
    getTasks(): SidebarTask[];
    search(query: string, limit: number): Promise<TaskSearchResponse>;
    subscribe(onChange: (unavailable?: boolean) => void): () => void;
    open(hit: TaskSearchHit): Promise<void>;
    translate(key: string, params?: Record<string, string | number>): string;
}
export class TaskSearchDialog {
    private readonly dialog = document.createElement('dialog');
    private readonly input: HTMLInputElement;
    private readonly list: HTMLElement;
    private readonly status: HTMLElement;
    private readonly statusLabel = document.createTextNode('');
    private statusKey = '';
    private readonly spinner: HTMLElement;
    private readonly more: HTMLButtonElement;
    private readonly cache = new Map<string, TaskSearchHit[]>();
    private items: TaskSearchHit[] = [];
    private pattern = compileTaskSearch('');
    private limit = TASK_SEARCH_PAGE_SIZE;
    private generation = 0;
    private timer?: ReturnType<typeof setTimeout>;
    private unsubscribe?: () => void;
    private running?: number;
    private refreshRequested = false;
    private composing = false;
    private opening = false;
    private origin?: HTMLElement;
    private visible = false;
    private openGuard?: ReturnType<typeof setTimeout>;
    /**
     * 伴生遮罩：原生 dialog 的 ::backdrop 恒铺满视口，Linux 自绘圆角窗口下会盖住
     * 四周透明阴影边距（遮罩超出窗口外框），故暗色与模糊由它承担并内缩到内容矩形。
     */
    private scrim?: { dispose(): void };

    constructor(private readonly options: Options) {
        ensureOverlayStyles();
        this.dialog.className = 'od-task-search od-overlay';
        this.dialog.innerHTML = `
            <div class="od-task-search-top">
                <input type="text" autocomplete="off" spellcheck="false">
                <button type="button" class="od-task-search-close">×</button>
            </div>
            <div class="od-task-search-heading"><span></span><span class="od-task-search-spinner" hidden></span></div>
            <div class="od-task-search-scroll">
                <div class="od-task-search-results"></div>
                <button type="button" class="od-task-search-more" hidden></button>
                <div class="od-task-search-status" role="status"></div>
            </div>`;
        this.input = this.dialog.querySelector('input')!;
        this.list = this.dialog.querySelector('.od-task-search-results')!;
        this.status = this.dialog.querySelector('.od-task-search-status')!;
        this.status.append(this.statusLabel);
        this.spinner = this.dialog.querySelector('.od-task-search-spinner')!;
        this.more = this.dialog.querySelector('.od-task-search-more')!;
        this.input.maxLength = TASK_SEARCH_MAX_QUERY;

        const close = this.dialog.querySelector<HTMLButtonElement>('.od-task-search-close')!;
        close.addEventListener('click', () => this.hide());
        this.more.addEventListener('click', () => {
            this.limit = TASK_SEARCH_MAX_RESULTS;
            void this.run(++this.generation);
        });
        this.input.addEventListener('compositionstart', () => {
            this.composing = true;
            this.generation++;
            clearTimeout(this.timer);
            this.timer = undefined;
        });
        this.input.addEventListener('compositionend', () => {
            this.composing = false;
            this.changed();
        });
        this.input.addEventListener('input', () => {
            if (!this.composing) this.changed();
        });
        // No new search keyboard shortcuts in this iteration.
        // Esc 关闭浮层：cancel 是原生关闭的前置事件，这里 preventDefault 后走 hide()，
        // 保证退订、清计时器和 DOM 移除都同步完成。
        this.dialog.addEventListener('cancel', (event) => {
            event.preventDefault();
            this.hide();
        });
        // 兜底同步状态：原生关闭路径（如 Chromium 对连续 Esc 的强制关闭）不经过 hide()，
        // 若不同步 visible，show() 会一直走 early-return 分支导致浮层再也打不开。
        this.dialog.addEventListener('close', () => {
            if (this.visible) this.hide();
        });
        this.dialog.addEventListener('click', (event) => {
            if (event.target !== this.dialog) return;
            const rect = this.dialog.getBoundingClientRect();
            if (
                event.clientX < rect.left ||
                event.clientX > rect.right ||
                event.clientY < rect.top ||
                event.clientY > rect.bottom
            ) {
                if (this.openGuard) return;
                this.hide();
            }
        });
        this.list.addEventListener('click', (event) => {
            const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-task-id]');
            const hit = this.items.find((item) => item.taskId === button?.dataset.taskId);
            if (hit) void this.select(hit);
        });
        document.addEventListener('task-list-updated', this.invalidate);
    }
    refreshTranslations(): void {
        if (!this.visible) return;
        const t = (key: string) => this.options.translate('renderer.taskSearch.' + key);
        this.dialog.setAttribute('aria-label', t('title'));
        this.input.placeholder = t('placeholder');
        this.input.title = this.options.translate('renderer.taskSearch.wildcardHint', { max: TASK_SEARCH_MAX_WILDCARD_GAP });
        this.input.setAttribute('aria-label', this.input.placeholder);
        this.dialog.querySelector('.od-task-search-heading > span')!.textContent = t('chats');
        this.spinner.setAttribute('aria-label', t('searching'));
        const close = this.dialog.querySelector<HTMLButtonElement>('.od-task-search-close')!;
        close.title = t('close');
        close.setAttribute('aria-label', close.title);
        this.more.textContent = t('more');
        this.statusLabel.data = this.statusKey ? t(this.statusKey) : '';
        const retry = this.status.querySelector('button');
        if (retry) retry.textContent = t('retry');
    }

    show(): void {
        if (this.visible) {
            this.input.focus();
            return;
        }
        this.origin = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
        this.scrim = createOverlay();
        document.body.append(this.dialog);
        this.visible = true;
        this.refreshTranslations();
        this.unsubscribe = this.options.subscribe(this.indexChanged);
        this.dialog.showModal();
        clearTimeout(this.openGuard);
        this.openGuard = setTimeout(() => {
            this.openGuard = undefined;
        }, BACKDROP_GUARD_MS);
        this.input.focus();
        this.changed();
    }
    hide(): void {
        this.visible = false;
        this.generation++;
        clearTimeout(this.timer);
        this.timer = undefined;
        clearTimeout(this.openGuard);
        this.openGuard = undefined;
        this.refreshRequested = false;
        this.unsubscribe?.();
        this.unsubscribe = undefined;
        this.dialog.close();
        this.dialog.remove();
        this.scrim?.dispose();
        this.scrim = undefined;
        this.origin?.focus();
    }
    destroy(): void {
        this.hide();
        this.cache.clear();
        document.removeEventListener('task-list-updated', this.invalidate);
    }
    private invalidate = () => {
        this.cache.clear();
        if (!this.visible || this.composing || this.opening) return;
        this.items = this.results(this.items);
        this.render();
        // Metadata updates do not cancel an input query or invalidate its response.
        // Persisted body changes arrive through the index notification below.
    };
    private indexChanged = (unavailable = false) => {
        this.cache.clear();
        if (!this.visible || !this.pattern.query) return;
        if (unavailable) {
            ++this.generation;
            clearTimeout(this.timer);
            this.timer = undefined;
            this.refreshRequested = false;
            this.showSearchError();
            return;
        }
        this.refreshRequested = true;
        if (this.composing || this.opening || this.timer !== undefined || this.running === this.generation) return;
        void this.run(this.generation, true);
    };
    private results(indexed: TaskSearchHit[] = []): TaskSearchHit[] {
        const bodyHits = new Map(indexed.filter((hit) => hit.messageId).map((hit) => [hit.taskId, hit]));
        const matches: { hit: TaskSearchHit; activity: number }[] = [];
        const { query, literal, find } = this.pattern;
        const wildcard = literal === undefined;
        for (const task of this.options.getTasks()) {
            if (task.internal || !(task.task_name?.trim() || task.name_pending)) continue;
            const title = normalizeSearchText(task.task_name || '', wildcard);
            const workspace = normalizeSearchText(task.workspace || '', wildcard);
            const priority = !query ? 0 : title === literal ? 3 : find(title) ? 2 : find(workspace) ? 1 : 0;
            const body = bodyHits.get(task.task_id);
            if (query && !priority && !body) continue;
            // Read metadata once from the live list; only body matches come from the index/cache.
            matches.push({
                hit: {
                    taskId: task.task_id,
                    title: task.task_name || '',
                    workspace: task.workspace || '',
                    messageId: body?.messageId,
                    snippet: body?.snippet || '',
                    priority
                },
                activity: getTaskActivityTimestamp(task)
            });
        }
        return matches
            .sort((a, b) => b.hit.priority - a.hit.priority || b.activity - a.activity)
            .slice(0, this.limit)
            .map(({ hit }) => hit);
    }
    private changed(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.refreshRequested = false;
        const generation = ++this.generation;
        this.pattern = compileTaskSearch(this.input.value);
        const { query } = this.pattern;
        this.limit = TASK_SEARCH_PAGE_SIZE;
        const cached = this.cache.get(query);
        this.items = this.results(cached);
        this.more.hidden = true;
        this.setStatus();
        this.setLoading(Boolean(query));
        this.render();
        if (query)
            this.timer = setTimeout(() => {
                this.timer = undefined;
                void this.run(generation);
            }, 150);
        else if (!this.items.length) this.setStatus('recentEmpty');
    }
    private async run(generation: number, quiet = false): Promise<void> {
        const { query } = this.pattern;
        if (!this.visible || this.composing || generation !== this.generation || !query) return;
        if (this.running === generation) {
            this.refreshRequested = true;
            return;
        }
        this.running = generation;
        this.refreshRequested = false;
        if (!quiet) this.setLoading(true);
        try {
            const result = await this.options.search(query, this.limit);
            if (!this.visible || generation !== this.generation) return;
            const incoming = this.results(result.items);
            // Keep row order stable until indexing completes, while dropping obsolete hits.
            const remaining = new Map(incoming.map((hit) => [hit.taskId, hit]));
            this.items = result.indexing
                ? this.items
                      .flatMap((hit) => {
                          const current = remaining.get(hit.taskId);
                          remaining.delete(hit.taskId);
                          return current ? [current] : [];
                      })
                      .concat([...remaining.values()])
                : incoming;
            this.cache.delete(query);
            this.cache.set(query, this.items);
            if (this.cache.size > 20) this.cache.delete(this.cache.keys().next().value!);
            this.render();
            this.more.hidden = !result.hasMore || this.limit >= TASK_SEARCH_MAX_RESULTS;
            this.setLoading(result.indexing);
            const status = result.failedTasks
                ? 'incomplete'
                : result.indexing
                  ? 'indexing'
                  : !this.items.length
                    ? 'empty'
                    : result.hasMore && this.limit >= TASK_SEARCH_MAX_RESULTS
                      ? 'refine'
                      : '';
            this.setStatus(status);
        } catch {
            if (!this.visible || generation !== this.generation) return;
            this.refreshRequested = false;
            this.showSearchError();
        } finally {
            if (this.running === generation) this.running = undefined;
            if (this.visible && generation === this.generation && this.refreshRequested) {
                void this.run(generation, true);
            }
        }
    }
    private setStatus(key = ''): void {
        this.statusKey = key;
        this.statusLabel.data = key ? this.t(key) : '';
        this.status.replaceChildren(this.statusLabel);
    }
    private showSearchError(): void {
        this.setLoading(false);
        this.setStatus('error');
        this.more.hidden = true;
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = this.t('retry');
        retry.addEventListener('click', () => void this.run(++this.generation), { once: true });
        this.status.append(' ', retry);
    }
    private render(): void {
        const existing = new Map(
            Array.from(this.list.children).map((node) => [
                (node as HTMLElement).dataset.taskId,
                node as HTMLButtonElement
            ])
        );
        for (const hit of this.items) {
            const button = existing.get(hit.taskId) || document.createElement('button');
            existing.delete(hit.taskId);
            button.type = 'button';
            button.className = 'od-task-search-result';
            button.dataset.taskId = hit.taskId;
            button.disabled = this.opening;
            const title = document.createElement('span');
            title.className = 'od-task-search-result-title';
            this.highlight(title, hit.title || this.t('untitled'));
            const workspace = document.createElement('span');
            workspace.className = 'od-task-search-workspace';
            workspace.textContent = hit.workspace.split(/[\\/]/).filter(Boolean).at(-1) || '';
            workspace.title = hit.workspace;
            const line = document.createElement('span');
            line.className = 'od-task-search-result-line';
            line.append(title, workspace);
            const snippet = document.createElement('span');
            snippet.className = 'od-task-search-snippet';
            snippet.hidden = !hit.snippet;
            this.renderSnippet(snippet, hit.snippet);
            button.replaceChildren(line, snippet);
            this.list.append(button);
        }
        for (const node of existing.values()) node.remove();
    }
    private renderSnippet(element: HTMLElement, value: string): void {
        this.highlight(element, value);
        const match = element.querySelector('mark');
        if (!match) return;
        // Reserve space for the first match; context yields to it as the row narrows.
        // Keep all text in the DOM so resizing can reveal it without another search.
        const before = document.createElement('span');
        before.className = 'od-task-search-snippet-before';
        const context = document.createElement('bdi');
        while (element.firstChild && element.firstChild !== match) {
            context.append(element.firstChild);
        }
        before.append(context);
        const after = document.createElement('span');
        after.className = 'od-task-search-snippet-after';
        while (match.nextSibling) after.append(match.nextSibling);
        element.classList.add('od-task-search-snippet-matched');
        element.replaceChildren(before, match, after);
    }
    private highlight(element: HTMLElement, value: string): void {
        const { find, literal } = this.pattern;
        const compact = compactSearchText(value, literal === undefined);
        const lower = compact.toLowerCase();
        value = compact.replace(/\n/gu, ' ');
        let position = 0;
        let match = find(lower);
        while (match) {
            const [start, end] = match;
            element.append(document.createTextNode(value.slice(position, start)));
            const mark = document.createElement('mark');
            mark.textContent = value.slice(start, end);
            element.append(mark);
            position = end;
            match = literal === undefined ? undefined : find(lower, position);
        }
        element.append(document.createTextNode(value.slice(position)));
    }
    private async select(hit: TaskSearchHit): Promise<void> {
        if (this.opening) return;
        this.opening = true;
        clearTimeout(this.timer);
        this.timer = undefined;
        this.refreshRequested = false;
        const generation = ++this.generation;
        this.setLoading(true);
        this.setStatus('opening');
        this.render();
        try {
            await this.options.open(hit);
            if (this.visible && generation === this.generation) this.hide();
        } catch {
            if (this.visible && generation === this.generation) {
                this.setStatus('openError');
                this.setLoading(false);
            }
        } finally {
            this.opening = false;
            this.render();
        }
    }
    private t(key: string): string {
        return this.options.translate('renderer.taskSearch.' + key);
    }
    private setLoading(loading: boolean): void {
        this.spinner.hidden = !loading;
        this.more.disabled = loading;
    }
}
