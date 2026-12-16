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

// 由 createOpenDeskOfficeViteAliases 映射到 GenOffice Sheets 自带的 CSV 导入器。
declare module '@genoffice/xlsx-gateway/gateway/csv-import' {
    export function decodeCsvBuffer(bytes: Uint8Array, preferred?: string): string;
    export function resolveImportDelimiter(text: string): string;
    export function parseCsv(text: string, delimiter?: string): string[][];
    export function blankXlsxBuffer(sheetName?: string): Promise<Buffer>;
    export function buildWorksheetXml(rows: readonly (readonly string[])[]): string;
}

declare module '@genoffice/xlsx-gateway/gateway/xlsx-styles' {
    export class StylesheetEditor {
        constructor(stylesXml: string);
        resolveStyle(
            baseIndex: number,
            style: { fontSize: number; wrapText: boolean; bold?: boolean; fillColor?: string }
        ): number;
        serialize(): string;
    }
}
