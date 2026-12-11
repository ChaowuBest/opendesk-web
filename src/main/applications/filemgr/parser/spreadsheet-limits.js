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

/**
 * ZIP 表格在交给 SheetJS 前先按实际解压体积验收，并重建归档，
 * 避免两个 ZIP 解析器对同一份原始元数据采用不同的解释。
 */

import fs from 'fs';
import AdmZip from 'adm-zip';
import yauzl from 'yauzl';

/** 10 万行 × 6 列的常见报表解压后约 38MB。 */
export const SPREADSHEET_MAX_INFLATE_BYTES = 50 * 1024 * 1024;
export const SPREADSHEET_MAX_FULL_TEXT_CHARS = 16 * 1024 * 1024;
export const SPREADSHEET_DEFAULT_INDEX_CHARS = 256 * 1024;
export const SPREADSHEET_MAX_ZIP_ENTRIES = 10000;
export const SPREADSHEET_MAX_COLUMNS = 16384;

const MAX_INPUT_BYTES = SPREADSHEET_MAX_INFLATE_BYTES;
const ZIP_STORED = 0;

async function readZipDirectory(zipfile) {
    const entries = [];
    let inflatedBytes = 0;
    for await (const entry of zipfile.eachEntry()) {
        inflatedBytes += entry.uncompressedSize;
        if (inflatedBytes > SPREADSHEET_MAX_INFLATE_BYTES) {
            return { entries: [], inflatedBytes, exceedsBudget: true };
        }
        entries.push(entry);
    }
    return { entries, inflatedBytes, exceedsBudget: false };
}

/** 测量声明体积，超限时返回部分和（下界）。 */
export async function measureSpreadsheetInflate(filePath) {
    try {
        const zipfile = await yauzl.openPromise(filePath, { autoClose: false });
        try {
            if (zipfile.entryCount > SPREADSHEET_MAX_ZIP_ENTRIES) return null;
            const { inflatedBytes, exceedsBudget } = await readZipDirectory(zipfile);
            return { inflatedBytes, exceedsBudget };
        } finally {
            zipfile.close();
        }
    } catch {
        return null;
    }
}

async function readInput(filePath) {
    const file = await fs.promises.open(filePath, 'r');
    try {
        const { size } = await file.stat();
        if (size > MAX_INPUT_BYTES) return null;
        const buffer = Buffer.allocUnsafe(size);
        let offset = 0;
        while (offset < size) {
            const { bytesRead } = await file.read(buffer, offset, size - offset, offset);
            if (bytesRead === 0) break;
            offset += bytesRead;
        }
        return buffer.subarray(0, offset);
    } finally {
        await file.close();
    }
}

/** 返回供 SheetJS 全量解析的有界输入，null 表示超出预算。 */
export async function readSpreadsheetBuffer(filePath) {
    const buffer = await readInput(filePath);
    if (!buffer) return null;
    // 与 SheetJS 的格式嗅探条件一致，非 ZIP 的旧版 XLS 等仍交给 SheetJS。
    if (!(buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] < 9 && buffer[3] < 9)) return buffer;

    const zipfile = await yauzl.fromBufferPromise(buffer, { autoClose: false });
    try {
        if (zipfile.entryCount > SPREADSHEET_MAX_ZIP_ENTRIES) return null;
        const { entries, exceedsBudget } = await readZipDirectory(zipfile);
        if (exceedsBudget) return null;

        const checked = new AdmZip();
        let remaining = SPREADSHEET_MAX_INFLATE_BYTES;
        for (const entry of entries) {
            const stream = await zipfile.openReadStreamPromise(entry);
            const chunks = [];
            let size = 0;
            for await (const chunk of stream) {
                remaining -= chunk.length;
                if (remaining < 0) return null;
                size += chunk.length;
                chunks.push(chunk);
            }
            const stored = checked.addFile(entry.fileName, Buffer.concat(chunks, size));
            stored.header.method = ZIP_STORED;
        }
        return checked.toBuffer();
    } finally {
        zipfile.close();
    }
}
