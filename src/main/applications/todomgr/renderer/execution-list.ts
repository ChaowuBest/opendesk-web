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

import { escapeHtml as esc } from '../../../../common/utils/escape.js';
import { isRunBusy, runActivity, type GlobalTodo } from '../common.js';
import type { Run } from '../automation-runs.js';
import type { createTranslatorForTodoMgr } from '../locale/renderer.js';
import { icon } from './icons.js';
import { renderDropdownSelect } from '../../../../renderer/components/dropdown-select.js';

export interface ExecutionSource {
    id: string;
    title: string;
    todo?: GlobalTodo;
    runs: Run[];
}

type Translator = ReturnType<typeof createTranslatorForTodoMgr>;

export function formatDate(date: Date, t: Translator) {
    const month = date.getMonth() + 1;
    return t('date.format.monthDayTime', {
        month,
        monthName: t('date.month.' + month),
        day: date.getDate(),
        time: date.toTimeString().slice(0, 5)
    });
}

function day(date: Date) {
    return [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, '0'),
        String(date.getDate()).padStart(2, '0')
    ].join('-');
}

/**
 * 实测该 locale 时间列最宽文本的宽度（像素，取整后 +3px 余量）。
 *
 * 时间列要跨行对齐（各行时间左边缘与删除按钮共线），所以取「今天/昨天 + 时:分」与日期格式
 * 里最宽的一条，而不是让每行按自身内容 auto 宽。固定 91px 在中文下比实测最宽值（约 80px）
 * 多出一截空白，在其它 locale 又可能不够。
 *
 * 返回 0 表示量不出来（容器未挂载或 display:none），调用方应保留上一次的有效宽度，
 * 交给 CSS 的 91px 兜底。
 */
export function measureRunStampWidth(container: HTMLElement | null | undefined, t: Translator): number {
    const doc = container?.ownerDocument;
    if (!doc || !container) return 0;
    const probe = doc.createElement('time');
    probe.setAttribute('aria-hidden', 'true');
    // 与真实 <time> 同字号、同数字等宽；探针自身定位脱离文档流，避免影响行高
    probe.style.cssText =
        'position:absolute;visibility:hidden;pointer-events:none;white-space:nowrap;font-size:var(--fs-sm);font-variant-numeric:tabular-nums;';
    container.appendChild(probe);
    try {
        const samples = [
            `${t('renderer.todo.datetime.today')} 23:59`,
            `${t('center.yesterday')} 23:59`,
            formatDate(new Date(2026, 11, 30, 23, 59), t)
        ];
        let width = 0;
        for (const text of samples) {
            probe.textContent = text;
            const measured = probe.getBoundingClientRect().width;
            if (Number.isFinite(measured) && measured > width) width = measured;
        }
        // 与侧边栏时间列同一口径：取整后再留 3px，防个别设备日期末尾被截断一格
        return width > 0 ? Math.ceil(width) + 3 : 0;
    } finally {
        probe.remove();
    }
}

function status(r: Run) {
    return isRunBusy(r) ? 'running' : r.status;
}

export class ExecutionList {
    filter: Record<string, string> = {};
    showFilters = false;
    selected?: Set<string>;
    matches: Run[] = [];
    latest?: string;
    anchor?: string;
    limit = 60;

    get selectedRuns() {
        const ids = this.selected;
        return ids ? this.matches.filter((r) => ids.has(r.id)) : [];
    }

    toggle(id: string) {
        if (!this.selected?.delete(id)) this.selected?.add(id);
    }

    render(source: ExecutionSource, t: Translator, appText: Translator, starting: boolean) {
        const f = this.filter;
        const label = (key: string) => esc(t('center.' + key));
        const now = new Date();
        const daysAgo = (days: number) => {
            const date = new Date(now);
            date.setDate(date.getDate() - days);
            return day(date);
        };
        const today = day(now);
        const yesterday = daysAgo(1);
        const since = f.period === 'custom' ? f.from : daysAgo(Number(f.period || 1) - 1);
        const scoped = source.runs;
        const running = scoped.find(isRunBusy);
        const matches = (this.matches = scoped.filter((r) => {
            if ((f.status && status(r) !== f.status) || (f.unread && !r.unread)) return false;
            if (!f.period) return true;
            const date = day(new Date(runActivity(r)));
            return (!since || date >= since) && (!f.until || date <= f.until);
        }));
        // Notifications and next/previous can reach a run beyond the last rendered page.
        if (this.anchor) this.limit = Math.max(this.limit, matches.findIndex((r) => r.id === this.anchor) + 1);
        const selected = this.selectedRuns;
        if (this.selected && this.selected.size !== selected.length) this.selected = new Set(selected.map((r) => r.id));
        const ids = this.selected;
        const actionable = selected.filter((r) => !isRunBusy(r));
        const scope: string[] = [];
        const pick = (key: string, base: string, options: Map<string, string>) => {
            const text = options.get(f[key]);
            if (text) scope.push(esc(text));
            // 原生 select 的展开菜单由操作系统绘制（Windows 是蓝条选中、行高不受样式控制，
            // 其它平台观感差异更大），换成 od-dropdown 自绘面板，与模板列表等处的下拉同源。
            // 面板宽度按选项自适应（matchTriggerWidth:false），不被短触发器截断。
            return renderDropdownSelect({
                id: `filter-${key}`,
                label: t('center.' + base),
                value: f[key] ?? '',
                options: [
                    { value: '', label: t('center.' + base) },
                    ...Array.from(options, ([id, name]) => ({ value: id, label: name }))
                ],
                compact: true,
                matchTriggerWidth: false,
                attributes: `data-filter="${key}"`
            });
        };
        const states = new Map([
            ['succeeded', t('center.succeeded')],
            ['failed', appText('renderer.sidebar.historyStatusFailed')],
            ['running', appText('renderer.sidebar.running')],
            ['stopped', appText('renderer.sidebar.historyStatusStopped')],
            ['interrupted', t('center.interrupted')]
        ]);
        const period = new Map([
            ['1', t('renderer.todo.datetime.today')],
            ['7', t('center.week')],
            ['30', t('center.month')],
            ['custom', t('center.custom')]
        ]);
        const filters = pick('status', 'allStates', states) + pick('period', 'allDates', period);
        let dates = '';
        if (f.period === 'custom') {
            scope.push(esc([f.from, f.until].filter(Boolean).join(' – ')));
            dates = `<input type="date" id="filter-from" data-filter="from" value="${esc(f.from || '')}" max="${f.until || today}" aria-label="${label('from')}">${label('to')}<input type="date" id="filter-until" data-filter="until" value="${esc(f.until || '')}" min="${f.from || ''}" max="${today}" aria-label="${label('until')}">`;
        }
        if (f.unread) scope.push(label('onlyUnread'));
        const description = scope.join(' · ');
        const clear = description ? `<button data-action="reset" class="link">${label('reset')}</button>` : '';
        const execute =
            source.todo && source.id !== 'memory-review'
                ? running
                    ? `<button class="run-action danger" data-action="stop" data-run="${esc(running.id)}" ${running.taskId ? '' : 'disabled'}>${icon('stop')}${label('stop')}</button>`
                    : `<button class="run-action" data-action="start" ${starting ? 'disabled' : ''}>${icon('play')}${label('start')}</button>`
                : '';
        // 批量操作与筛选一致：保留「执行历史 (N)」标题行，把批量工具栏作为下一行弹出来，
        // 不再用批量栏替换标题行（替换会让标题与操作按钮消失、整行高度跳变）。
        const batchBar = !ids
            ? ''
            : `<div class="select-mode w-full">${description ? `<small class="selection-scope flex gap-[9px] text-(--quiet) fs-md px-[5px] pb-[7px]">${description}</small>` : ''}
            <div class="batch flex flex-wrap items-center justify-between gap-x-2.5 gap-y-[5px] px-2 py-1.5 rounded-[9px] bg-(--accent-tint)"><div class="selection-count flex items-center whitespace-nowrap gap-2.5 @max-[371px]:gap-[7px]">
            <label class="check @max-[371px]:text-[length:var(--fs-md)] inline-flex items-center gap-1.5 cursor-pointer"><input id="batch-select" type="checkbox" ${ids.size && ids.size === matches.length ? 'checked' : ''}>${description ? label('selectFiltered') : esc(appText('renderer.taskview.menu.selectAll'))} (${matches.length})</label>
            <b class="font-medium text-(--accent)" role="status">${esc(t('center.chosen', { count: ids.size }))}</b></div>
            <div class="selection-actions [&_button]:font-[450] [&_button]:py-1 [&_button]:px-[7px] @max-[371px]:[&_button]:px-[5px] @max-[371px]:text-[length:var(--fs-md)] ml-auto flex items-center gap-0.5 whitespace-nowrap"><button data-action="read" ${actionable.some((r) => r.unread) ? '' : 'disabled'}>${label('read')}</button>
            <button class="danger" data-action="remove" ${actionable.length ? '' : 'disabled'}>${icon('trash')}${label('remove')}</button>
            <span class="thin-divider h-[15px] w-px bg-(--accent-border) mx-[3px]"></span><button data-action="done">${label('done')}</button></div></div></div>`;
        const toolbar = `<div class="tools flex flex-wrap items-center min-h-[28px] gap-x-3.5 gap-y-2.5 @max-[651px]:gap-1.5 @max-[441px]:gap-1 @max-[311px]:flex-col @max-[311px]:items-stretch"><h2 aria-live="polite">${label('runHistory')} <span class="result-count fs-md text-(--quiet) font-normal tabular-nums">(${matches.length})</span></h2>
            <div class="histactions text-(--quiet) gap-1 @max-[651px]:gap-0.5 ml-auto flex items-center"><button class="${description ? 'link' : 'subtle'}" aria-expanded="${this.showFilters}" id="filter-toggle" data-action="filters">${icon('sliders')}${label(description ? 'filtered' : 'filter')}</button>
            <button id="batch-start" class="subtle" data-action="batch" aria-expanded="${!!ids}" ${matches.length || ids ? '' : 'disabled'}>${icon('list-check')}${label('manage')}</button>${execute}</div>
            ${ids ? batchBar : this.showFilters ? `<div class="filters flex items-center flex-wrap gap-2 w-full bg-(--linen) px-2.5 py-[9px] rounded-[9px]">${filters}${dates}<label class="check ml-[5px] inline-flex items-center gap-1.5 cursor-pointer"><input id="filter-unread" data-filter="unread" type="checkbox" ${f.unread ? 'checked' : ''}>${label('onlyUnread')}</label>${clear}</div>` : description ? `<div class="selection-scope flex flex-wrap items-center gap-[9px] text-(--quiet) fs-md w-full">${description}${clear}</div>` : ''}</div>`;
        const row = (r: Run) => {
            const id = esc(r.id);
            const checked = ids?.has(r.id);
            const date = new Date(runActivity(r));
            const dateKey = day(date);
            const relative =
                dateKey === today
                    ? t('renderer.todo.datetime.today')
                    : dateKey === yesterday
                      ? t('center.yesterday')
                      : '';
            const stamp = esc(relative ? relative + ' ' + date.toTimeString().slice(0, 5) : formatDate(date, t));
            const busy = isRunBusy(r);
            const glyph = busy ? 'busy' : !r.unread ? 'bubble' : status(r) === 'succeeded' ? 'ok' : 'failed';
            const state = esc(states.get(status(r))!);
            const summary = r.summary ? esc(r.summary) : busy || r.status !== 'succeeded' ? state : label('noSummary');
            return `<article class="record relative flex items-start min-w-0 rounded-lg hover:bg-(--hover) has-focus-visible:bg-(--hover) ${checked ? 'picked' : ''} ${ids ? 'selecting' : this.anchor === r.id ? 'anchored' : ''}">
                ${ids ? `<input type="checkbox" id="check-${id}" data-check="${id}" aria-label="${esc(source.title)} ${stamp}" ${checked ? 'checked' : ''}>` : ''}
                <button class="recordbtn flex-1 text-left" id="run-${id}" data-action="open" data-run="${id}">
                    <span class="status inline-flex items-center justify-center w-4 h-(--run-line) text-(--muted)" title="${state}"><span class="glyph grid place-items-center ${glyph === 'ok' ? 'text-(--state-green)' : glyph === 'failed' ? 'text-(--red)' : ''}">${busy ? '<i class="size-3 animate-spin rounded-full border-[1.7px] border-(--line) border-t-(--red)"></i>' : icon(glyph)}</span><span class="sr-only">${state}</span></span>
                    <span class="recsummary truncate @max-[501px]:row-start-2 @max-[501px]:col-start-2 @max-[501px]:col-end-[-1]">${summary}</span>
                    <time class="row-start-1 col-start-4 justify-self-end @max-[501px]:col-start-2 @max-[501px]:justify-self-start whitespace-nowrap text-(--quiet) fs-sm tabular-nums" title="${esc(date.toLocaleString())}">${stamp}</time>
                </button>
                ${ids || busy ? '' : `<button class="record-actions p-0 absolute size-(--action-size) text-(--quiet) transition-opacity" data-action="remove" data-run="${id}" title="${label('removeOne')}" aria-label="${label('removeOne')}">${icon('trash')}</button>`}
            </article>`;
        };
        const outside = this.latest && scoped.some((r) => r.triggerId === this.latest && !matches.includes(r));
        return `<section class="history"><div class="history-head sticky top-0 bg-(--paper) py-1.5 border-b border-(--rule) z-1">${toolbar}</div>
            ${outside ? `<div class="notice flex items-center gap-2.5 flex-wrap px-[13px] py-[9px] mb-3 rounded-[9px] bg-(--accent-tint)">${label('outside')}<button class="link" data-action="reveal">${label('reveal')}</button></div>` : ''}
            ${!matches.length && description ? `<div class="empty"><h2>${label('noResults')}</h2>${clear}</div>` : ''}
            <div class="stack grid grid-cols-1 gap-0.5 pt-1">${matches.slice(0, this.limit).map(row).join('')}</div>
            ${matches.length > this.limit ? '<div class="history-end h-px"></div>' : ''}</section>`;
    }
}
