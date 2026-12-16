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

import { csvParseRows } from 'd3-dsv';

const MAX_ROWS = 500;
const MAX_COLUMNS = 64;
const MAX_CHARACTERS = 1_000_000;

export function renderInspirationCsv(
    source: string,
    title: string,
    translate: (key: string, params?: Record<string, string | number>) => string
): HTMLElement {
    // 限制解析量与 DOM 规模。截取文本时最后一行可能只有半个带换行的引号字段，不能展示成完整记录。
    const truncated = source.length > MAX_CHARACTERS;
    const text = source
        .slice(0, MAX_CHARACTERS)
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n');
    let hasExtraColumns = false;
    const rows = csvParseRows(text, (row, index) => {
        if (index > MAX_ROWS + 1) return null;
        if (row.length > MAX_COLUMNS) hasExtraColumns = true;
        return row.slice(0, MAX_COLUMNS);
    });
    if (truncated) rows.pop();
    if (!rows.length) {
        if (truncated) throw Object.assign(new Error('CSV record too large'), { code: 'fileTooLarge' });
        return document.createElement('pre');
    }
    const limited = truncated || hasExtraColumns || rows.length > MAX_ROWS + 1;
    rows.length = Math.min(rows.length, MAX_ROWS + 1);
    const width = Math.max(...rows.map((row) => row.length));
    const numeric = Array.from(
        { length: width },
        (_, column) =>
            rows.length > 1 &&
            rows.every((row, index) => !index || !row[column] || /^[-+]?\d+(?:\.\d+)?%?$/.test(row[column].trim()))
    );
    const container = document.createElement('div');
    container.className = 'inspiration-csv';
    if (limited) {
        const notice = document.createElement('div');
        notice.setAttribute('role', 'status');
        notice.textContent = translate('renderer.inspiration.csvLimit', { rows: rows.length - 1, columns: width });
        container.append(notice);
    }
    const table = document.createElement('table');
    table.setAttribute('aria-label', title);
    const header = document.createElement('thead');
    const body = document.createElement('tbody');
    table.append(header, body);
    for (const [index, row] of rows.entries()) {
        const tr = document.createElement('tr');
        for (let column = 0; column < width; column++) {
            const cell = document.createElement(index === 0 ? 'th' : 'td');
            if (index === 0) cell.setAttribute('scope', 'col');
            if (numeric[column]) cell.className = 'inspiration-csv-number';
            cell.textContent = row[column] ?? '';
            tr.append(cell);
        }
        (index === 0 ? header : body).append(tr);
    }
    container.append(table);
    return container;
}
