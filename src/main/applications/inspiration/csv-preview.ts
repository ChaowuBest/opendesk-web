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

import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { InspirationPreviewContent } from './common.js';

const MAX_DATA_ROWS = 500;
const MAX_COLUMNS = 64;
const MAX_CHARACTERS = 1_000_000;
const SAMPLE_SIZE = 64 * 1024;

/** GenOffice 的嵌入入口只接受 .xlsx。临时工作簿按内容复用，不写入案例目录或任务工作区。 */
export class CsvPreviewStore {
    private directory?: string;
    private readonly workbooks = new Map<string, Promise<InspirationPreviewContent>>();
    private disposed = false;

    async open(source: string): Promise<InspirationPreviewContent> {
        const bytes = await readFile(source);
        const key = createHash('sha256').update(bytes).digest('hex');
        const existing = this.workbooks.get(key);
        if (existing) return existing;
        const pending = this.convert(bytes, key).catch((error) => {
            this.workbooks.delete(key);
            throw error;
        });
        this.workbooks.set(key, pending);
        return pending;
    }

    private async convert(bytes: Buffer, key: string): Promise<InspirationPreviewContent> {
        // 只在首次打开 CSV 时加载 GenOffice 导入器及其压缩模块。
        const [
            { decodeCsvBuffer, parseCsv, resolveImportDelimiter, blankXlsxBuffer, buildWorksheetXml },
            { StylesheetEditor }
        ] = await Promise.all([
            import('@genoffice/xlsx-gateway/gateway/csv-import'),
            import('@genoffice/xlsx-gateway/gateway/xlsx-styles')
        ]);
        const decoded = decodeCsvBuffer(bytes);
        const delimiter = resolveImportDelimiter(decoded.slice(0, SAMPLE_SIZE));
        // GenOffice 一次解析整段输入。逐步扩大前缀，避免短行文件为仅显示 500 行分配上百万个数组。
        let rows: string[][];
        let truncated: boolean;
        for (let size = SAMPLE_SIZE; ; size = Math.min(size * 2, MAX_CHARACTERS)) {
            const text = decoded.slice(0, size);
            truncated = decoded.length > size;
            // 截断处可能在引号字段内。追加非空标记再舍弃末条，避免解析器清理末尾空行时误删完整记录。
            rows = parseCsv(truncated ? text + 'x' : text, delimiter);
            if (truncated) rows.pop();
            if (!truncated || size === MAX_CHARACTERS || rows.length > MAX_DATA_ROWS + 1) break;
        }
        const visible = rows.slice(0, MAX_DATA_ROWS + 1);
        if (truncated) {
            while (visible.at(-1)?.every((value) => value === '')) visible.pop();
        }
        const width = Math.max(0, ...visible.map((row) => row.length));
        const limited = truncated || rows.length > visible.length || width > MAX_COLUMNS;
        // 嵌入版 Sheets 忽略自定义列宽，给导入器生成的单元格设置换行，保留长文本。
        const workbook = new AdmZip(await blankXlsxBuffer('CSV'));
        const styles = new StylesheetEditor(workbook.readAsText('xl/styles.xml'));
        const body = styles.resolveStyle(0, { fontSize: 9, wrapText: true });
        const header = styles.resolveStyle(0, { fontSize: 9, wrapText: true, bold: true, fillColor: '#E0EEEC' });
        const xml = buildWorksheetXml(visible.map((row) => row.slice(0, MAX_COLUMNS)));
        const styled = xml.replace(/<c r="[A-Z]+(\d+)"/g, (cell, row) => `${cell} s="${row === '1' ? header : body}"`);
        workbook.updateFile('xl/worksheets/sheet1.xml', Buffer.from(styled));
        workbook.updateFile('xl/styles.xml', Buffer.from(styles.serialize()));
        if (this.disposed) throw new Error('CSV preview store disposed');
        this.directory ??= mkdtempSync(path.join(tmpdir(), 'opendesk-inspiration-csv-'));
        const filePath = path.join(this.directory, `${key}.xlsx`);
        await writeFile(filePath, workbook.toBuffer(), { mode: 0o600 });
        return {
            type: 'office',
            kind: 'sheets',
            filePath,
            ...(limited
                ? { csvLimit: { rows: Math.max(0, visible.length - 1), columns: Math.min(width, MAX_COLUMNS) } }
                : {})
        };
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.workbooks.clear();
        if (this.directory) rmSync(this.directory, { recursive: true, force: true });
    }
}
