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
 * spreadsheet-sample.js — 流式读取表格样本行
 *
 * 表格摘要只需要「表头 + 前 N 行」，但 SheetJS 的 XLSX.read 必须先把整份 sheet XML
 * 解压进内存再建单元格对象：实测解压后 1.1GB 的 xlsx 峰值 RSS 达 1.8GB。这里改为
 * yauzl 流式解压 + SAX 逐行解析，凑够样本行立即中止读取，内存不再随表格总行数增长。
 *
 * 共享字符串表（sharedStrings.xml）单独处理：它不受行预算约束，实测解压后 43MB 的表
 * 若整体读入并建成 string[] 会产生 110MB 以上的 RSS 增量，而样本可能只引用其中一个
 * 字符串。因此先扫 sheet 收集被引用的索引，再流式读取 sharedStrings 时只保留这些
 * 索引，越过最大引用索引即停止。
 *
 * 输出刻意保持 SheetJS 的 sheet 形状（地址键 + '!ref'），让调用方复用既有的单元格
 * 渲染与格式化逻辑，避免出现第二套数字/日期/locale 格式化实现。
 */

import { posix } from 'node:path';
import { StringDecoder } from 'string_decoder';
import yauzl from 'yauzl';
import { SaxesParser } from 'saxes';
import {
    SPREADSHEET_DEFAULT_INDEX_CHARS,
    SPREADSHEET_MAX_COLUMNS,
    SPREADSHEET_MAX_ZIP_ENTRIES
} from './spreadsheet-limits.js';

const WORKBOOK_ENTRY = 'xl/workbook.xml';
const WORKBOOK_RELS_ENTRY = 'xl/_rels/workbook.xml.rels';
const SHARED_STRINGS_ENTRY = 'xl/sharedStrings.xml';
const STYLES_ENTRY = 'xl/styles.xml';

/**
 * OOXML 内置数字格式（ECMA-376 对 id 0-163 的固定定义，Excel/WPS 直接按 id 引用）。
 *
 * 自定义格式（id >= 164）写在 styles.xml 的 numFmts 里，随文件一起读到；
 * 内置格式只给 id，必须查表。不能拿 XLSX.SSF.get_table() 兜底：
 * 本项目走 ESM，命名空间导入拿不到 SSF（只有 default 导出有），
 * 查不到时日期等内置格式会退化成 General，索引里就只剩一串纯数字。
 */
const BUILTIN_NUMBER_FORMATS = Object.freeze({
    0: 'General',
    1: '0',
    2: '0.00',
    3: '#,##0',
    4: '#,##0.00',
    9: '0%',
    10: '0.00%',
    11: '0.00E+00',
    12: '# ?/?',
    13: '# ??/??',
    14: 'm/d/yy',
    15: 'd-mmm-yy',
    16: 'd-mmm',
    17: 'mmm-yy',
    18: 'h:mm AM/PM',
    19: 'h:mm:ss AM/PM',
    20: 'h:mm',
    21: 'h:mm:ss',
    22: 'm/d/yy h:mm',
    37: '#,##0 ;(#,##0)',
    38: '#,##0 ;[Red](#,##0)',
    39: '#,##0.00;(#,##0.00)',
    40: '#,##0.00;[Red](#,##0.00)',
    45: 'mm:ss',
    46: '[h]:mm:ss',
    47: 'mmss.0',
    48: '##0.0E+0',
    49: '@'
});

/**
 * workbook / rels 两个成员的读入上限。
 *
 * 这两个成员本应只有几十 KB，超过上限说明文件畸变，按缺失处理而不是无界分配。
 */
const MAX_PART_BYTES = 8 * 1024 * 1024;

/**
 * styles.xml 的读入上限。
 *
 * 它是三者中唯一可能变大的（每个自定义数字格式都会写一条 numFmt），真实模板实测在 5MB 以内。
 * 设得比 MAX_PART_BYTES 宽松一些，同时避免为极少数畸变文件把几十 MB 转成字符串再喂给 SAX。
 * 超过上限时按「样式缺失」处理，单元格仍会用纯值兜底输出，不会整表判空。
 */
const MAX_STYLES_BYTES = 16 * 1024 * 1024;

/**
 * 单个 worksheet 流式读取的实际解压字节上限。
 * 行预算挡不住「行数很少但单行巨大」的表格（一行塞进上百 MB 文本），
 * 因此按真实读到的字节兜底：超出即停止，已读到的行照常返回。
 * 11 行样本远达不到这个量级，正常文件不受影响。
 */
const MAX_SHEET_BYTES = 32 * 1024 * 1024;
const MAX_WORKSHEET_BYTES = 64 * 1024 * 1024;
const MAX_SAMPLE_CELLS = 65536;
const MAX_UNRESOLVED_ROWS = 32;
const MAX_SHARED_STRING_BYTES = 64 * 1024 * 1024;
const MAX_SHARED_STRING_CHARS = 8 * 1024 * 1024;
const MAX_FORMAT_CHARS = 1024;
const MAX_ROW = 1048576;
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * 单个单元格保留的字符上限。
 *
 * 单元格文本按 chunk 逐个拼接，不设上限时一个塞满大段文本的单元格
 * 能把几十 MB 拼进内存；而摘要侧对单格文本本来就会截断
 * （chunk.js 的 TABLE_ABSTRACT_MAX_CELL_CHARS 是 80），保留几 KB 已远超所需。
 */
const MAX_CELL_CHARS = 8 * 1024;

/**
 * cellXfs 接受的样式条目上限。
 *
 * 每个 xf 只贡献一个 numFmtId，但条目数不受文件内容约束，畸形的 styles.xml
 * 可以有上百万条，全量收进数组会让内存膨胀数倍（实测 30MB 的 styles 峰值增量 111MB）。
 * 正常模板只有几百到几千条；样本只读前若干行，超出上限的样式索引根本用不到。
 */
const MAX_CELL_FORMATS = 8192;

/** 从同一个归档读取工作簿元数据，成员超过上限时按缺失处理。 */
async function readWorkbookParts(zipfile, entries) {
    const read = async (path, maxBytes) => {
        const entry = entries.get(path);
        if (!entry || entry.uncompressedSize > maxBytes) return '';
        const stream = await zipfile.openReadStreamPromise(entry);
        const chunks = [];
        let total = 0;
        for await (const chunk of stream) {
            total += chunk.length;
            if (total > maxBytes) return '';
            chunks.push(chunk);
        }
        return Buffer.concat(chunks, total).toString('utf8');
    };
    return {
        workbookXml: await read(WORKBOOK_ENTRY, MAX_PART_BYTES),
        relsXml: await read(WORKBOOK_RELS_ENTRY, MAX_PART_BYTES),
        stylesXml: await read(STYLES_ENTRY, MAX_STYLES_BYTES)
    };
}

/**
 * 写一个可复用的 SAX 解析器，把非法 XML 的同步抛错收进回调。
 * saxes 在 write()/close() 里同步抛错；这些调用位于 stream 事件回调中，
 * 不在此收口就会变成未捕获异常，让上层的 Promise 永不 settle。
 *
 * 出错后解析器内部状态已不可信，write/close 会直接短路不再触碰 saxes。
 * @param {{ onOpen?: Function, onClose?: Function, onText?: Function, onError: (e: Error) => void }} handlers
 */
function createXmlScanner({ onOpen, onClose, onText, onError }) {
    const parser = new SaxesParser({ xmlns: false });
    const localName = (name) => name.slice(name.indexOf(':') + 1);
    if (onOpen) parser.on('opentag', (tag) => onOpen(localName(tag.name), tag.attributes));
    if (onClose) parser.on('closetag', (tag) => onClose(localName(tag.name)));
    if (onText) {
        parser.on('text', onText);
        parser.on('cdata', onText);
    }
    let broken = false;
    const fail = (error) => {
        broken = true;
        onError(error);
    };
    /** 写入一段文本；返回是否已因解析错误失效 */
    const write = (text) => {
        if (broken) return true;
        if (!text) return false;
        try {
            parser.write(text);
            return false;
        } catch (error) {
            fail(error);
            return true;
        }
    };
    /** 结束解析；返回是否已因解析错误失效 */
    const close = () => {
        if (broken) return true;
        try {
            parser.close();
            return false;
        } catch (error) {
            fail(error);
            return true;
        }
    };
    return { write, close };
}

/** 用 SAX 解析小体积 XML；成员缺失时直接跳过 */
function scanXml(xml, onOpen, onClose, onText) {
    if (!xml) return;
    // 这三个成员（workbook / rels / styles）畸形时各自按无内容处理，
    // 不能把异常抛到 scanXml 的调用栈外——那样会让整个读取失败。
    const scanner = createXmlScanner({
        onOpen,
        onClose,
        onText,
        onError: () => {
            /* 畸形成员按无内容处理 */
        }
    });
    scanner.write(xml);
    scanner.close();
}

/** 解析 workbook / rels / styles 的文本内容 */
function parseWorkbookParts({ workbookXml, relsXml, stylesXml }) {
    // workbook.xml：sheet 名称顺序 + r:id，以及 1904 日期系统
    const sheetRefs = [];
    let date1904 = false;
    scanXml(
        workbookXml,
        (name, attributes) => {
            if (name === 'workbookPr' && attributes.date1904) {
                date1904 = attributes.date1904 === '1' || attributes.date1904 === 'true';
            }
            if (name === 'sheet') {
                let id;
                for (const [key, value] of Object.entries(attributes)) {
                    if (key === 'r:id' || key.endsWith(':id')) id = value;
                }
                sheetRefs.push({ name: attributes.name ?? '', relId: id });
            }
        },
        null,
        null
    );

    // workbook.xml.rels：r:id → worksheets/sheetN.xml
    const relTargets = new Map();
    scanXml(
        relsXml,
        (name, attributes) => {
            if (name === 'Relationship' && attributes.Id && attributes.TargetMode !== 'External') {
                relTargets.set(attributes.Id, attributes.Target ?? '');
            }
        },
        null,
        null
    );

    const sheetTargets = sheetRefs
        .map((sheet) => {
            const target = relTargets.get(sheet.relId);
            if (!target) return null;
            // Target 可能是相对 xl/ 的路径，也可能以 /xl/ 开头（绝对）
            const normalized = posix.resolve('/xl', target).slice(1);
            return { name: sheet.name, path: normalized };
        })
        .filter((sheet) => sheet !== null);

    // styles.xml：自定义数字格式表 + cellXfs 中每个样式索引对应的 numFmtId
    const customFormats = new Map();
    const cellFormats = [];
    let section = '';
    scanXml(
        stylesXml,
        (name, attributes) => {
            if (name === 'numFmts' || name === 'cellXfs' || name === 'cellStyleXfs') {
                section = name;
                return;
            }
            if (name === 'numFmt' && section === 'numFmts' && customFormats.size < MAX_CELL_FORMATS) {
                const id = Number(attributes.numFmtId);
                const code = attributes.formatCode ?? '';
                if (Number.isSafeInteger(id) && code.length <= MAX_FORMAT_CHARS) customFormats.set(id, code);
            }
            if (name === 'xf' && section === 'cellXfs') {
                // cellXfs 的条目数只受 styles.xml 体积约束，畸形文件可以有上百万条：
                // 全量收进数组会让内存膨胀数倍（实测 30MB 的 styles 峰值增量 111MB）。
                // 正常模板的 cellXfs 只有几百到几千条，超出部分对应的样式索引不会被样本用到。
                if (cellFormats.length < MAX_CELL_FORMATS) {
                    cellFormats.push(Number(attributes.numFmtId ?? 0));
                }
            }
        },
        (name) => {
            if (name === 'numFmts' || name === 'cellXfs' || name === 'cellStyleXfs') section = '';
        },
        null
    );

    return { sheetTargets, date1904, numberFormats: customFormats, cellFormats };
}

/** 把单元格地址（如 "AB12"）拆成行列号 */
function decodeAddress(address) {
    if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(address)) return null;
    let column = 0;
    let index = 0;
    for (; index < address.length; index++) {
        const code = address.charCodeAt(index);
        if (code < 65 || code > 90) break;
        column = column * 26 + (code - 64);
    }
    const row = Number(address.slice(index));
    if (row > MAX_ROW || column > SPREADSHEET_MAX_COLUMNS) return null;
    return { row: row - 1, column: column - 1 };
}

function appendCellText(value, text, maxChars = MAX_CELL_CHARS) {
    const room = maxChars - value.length;
    if (text.length <= room) return value + text;
    const last = text.charCodeAt(room - 1);
    return value + text.slice(0, last >= 0xd800 && last <= 0xdbff ? room - 1 : room);
}

function decodeSpreadsheetText(value) {
    return value.replace(/_x([\da-fA-F]{4})_/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

/** 把行列号编码为单元格地址 */
function encodeAddress(row, column) {
    let name = '';
    let value = column + 1;
    while (value > 0) {
        const remainder = (value - 1) % 26;
        name = String.fromCharCode(65 + remainder) + name;
        value = Math.floor((value - 1) / 26);
    }
    return `${name}${row + 1}`;
}

/**
 * 流式读取单个 worksheet 的前 maxRowsPerSheet 个原始行。
 *
 * 返回的单元格只是原始材料：共享字符串文本要等 sharedStrings 读完后回填，
 * 空行判定依赖格式化结果，因此这里既不解析共享字符串也不判定空行。
 *
 * 达到行预算后立即销毁流，但**不关闭 zipfile**：同一个 zipfile 还要继续读
 * 后续 sheet，关闭职责归调用方。
 * @returns {Promise<{ rows: object[], declaredFirstColumn: number | null, keptCells: number }>}
 */
function readWorksheetRaw(zipfile, entry, maxRowsPerSheet, maxCells, maxBytes, countBytes) {
    // readAllWorksheets 已在入口校验过；这里再挡一次，避免单独调用时无界读取。
    if (!(maxRowsPerSheet > 0))
        return Promise.reject(new RangeError('readWorksheetRaw requires a positive maxRowsPerSheet'));
    return new Promise((resolve, reject) => {
        zipfile.openReadStream(entry, (streamError, stream) => {
            if (streamError) return reject(streamError);
            const rows = [];
            let declaredFirstColumn = null;
            let currentRow = -1;
            let currentCell = null;
            let rowCells = [];
            let keptCells = 0;
            let rowsWithDirectValues = 0;
            let inValue = false;
            let inFormula = false;
            let inInlineText = false;
            /** 处于注音块内：rPh 里的 t 是假名注音，不属于单元格文本 */
            let inPhonetic = false;
            let settled = false;
            /** 本行已出现过的最大列号，用于补齐缺 r 属性的单元格 */
            let lastColumn = -1;
            // chunk 边界不保证落在 UTF-8 字符边界，必须用解码器跨 chunk 拼接
            const decoder = new StringDecoder('utf8');
            let sawFirstChunk = false;
            let inflatedBytes = 0;

            const finish = (error) => {
                if (settled) return;
                settled = true;
                try {
                    stream.destroy();
                } catch {
                    /* 提前中止读取时的销毁失败不影响结论 */
                }
                if (error) reject(error);
                else resolve({ rows, declaredFirstColumn, keptCells });
            };

            const scanner = createXmlScanner({
                onOpen: (name, attributes) => {
                    // 达成行预算后，同一 chunk 里剩余的行仍会继续分发事件，这里必须短路
                    if (settled) return;
                    if (name === 'dimension' && attributes.ref) {
                        const first = attributes.ref.split(':')[0];
                        const decoded = first ? decodeAddress(first) : null;
                        if (decoded && decoded.column >= 0) declaredFirstColumn = decoded.column;
                    } else if (name === 'row') {
                        // 缺 r 属性的行按紧跟上一行处理
                        currentRow = Number(attributes.r ?? currentRow + 2) - 1;
                        rowCells = [];
                        lastColumn = -1;
                    } else if (name === 'c') {
                        const ref = attributes.r;
                        // ECMA-376 里 c/@r 可选：缺失时按紧邻前一个单元格递增
                        const position = ref ? decodeAddress(ref) : { row: currentRow, column: lastColumn + 1 };
                        if (
                            !position ||
                            !Number.isInteger(position.row) ||
                            position.row < 0 ||
                            position.row >= MAX_ROW ||
                            position.column >= SPREADSHEET_MAX_COLUMNS
                        )
                            return;
                        lastColumn = position.column;
                        currentCell = {
                            address: ref ?? encodeAddress(position.row, position.column),
                            row: position.row,
                            column: position.column,
                            type: attributes.t,
                            styleIndex: attributes.s,
                            value: '',
                            formula: undefined
                        };
                    } else if (name === 'v') {
                        inValue = true;
                    } else if (name === 'f') {
                        inFormula = true;
                        if (currentCell && currentCell.formula === undefined) currentCell.formula = '';
                    } else if (name === 'rPh') {
                        inPhonetic = true;
                    } else if (name === 't' && currentCell?.type === 'inlineStr') {
                        inInlineText = true;
                    }
                },
                onText: (text) => {
                    if (settled || !currentCell) return;
                    if (inPhonetic) return;
                    // 单单元格字符上限：单元格文本会逐个 chunk 拼接，不设上限时
                    // 一个塞满大段文本的单元格能把几十 MB 拼进内存。
                    // 摘要侧本来就会截断单格文本，这里超限后直接停止累积。
                    if (inValue || inInlineText) currentCell.value = appendCellText(currentCell.value, text);
                    else if (inFormula) currentCell.formula = appendCellText(currentCell.formula, text);
                },
                onClose: (name) => {
                    if (settled) return;
                    if (name === 'v') inValue = false;
                    else if (name === 'f') inFormula = false;
                    else if (name === 'rPh') inPhonetic = false;
                    else if (name === 't') inInlineText = false;
                    else if (name === 'c' && currentCell) {
                        if (currentCell.value !== '') {
                            rowCells.push(currentCell);
                            keptCells++;
                            if (keptCells >= maxCells) {
                                rows.push({ cells: rowCells });
                                finish(null);
                            }
                        }
                        currentCell = null;
                    } else if (name === 'row') {
                        if (rowCells.length > 0) {
                            rows.push({ cells: rowCells });
                            if (rowCells.some((cell) => cell.type !== 's')) rowsWithDirectValues++;
                        }
                        rowCells = [];
                        // 共享字符串索引还未解析，允许读取少量候补行来补齐空字符串留下的缺口。
                        if (
                            rowsWithDirectValues >= maxRowsPerSheet ||
                            rows.length >= maxRowsPerSheet + MAX_UNRESOLVED_ROWS
                        )
                            finish(null);
                    }
                },
                onError: (error) => finish(error)
            });

            stream.on('data', (chunk) => {
                if (settled) return;
                inflatedBytes += chunk.length;
                countBytes(chunk.length);
                // 行预算挡不住「行数少但单行巨大」的表：按实际读到的字节兜底
                if (inflatedBytes > maxBytes) return finish(null);
                let text = decoder.write(chunk);
                // 首个 chunk 可能带 UTF-8 BOM，SAX 见到 U+FEFF 会直接报错
                if (!sawFirstChunk) {
                    sawFirstChunk = true;
                    if (text.length > 0 && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
                }
                scanner.write(text);
            });
            stream.on('error', (error) => finish(error));
            stream.on('end', () => {
                if (settled) return;
                scanner.write(decoder.end());
                scanner.close();
                finish(null);
            });
        });
    });
}

/**
 * 流式读取 sharedStrings.xml，只保留 neededIndexes 里的字符串。
 * 越过最大需要索引后立即中止：内存与「被样本引用的字符串数」成正比，
 * 而不是与整张表的总字符串数成正比。
 * @param {Set<number>} neededIndexes
 * @returns {Promise<Map<number, string>>}
 */
async function readSharedStrings(zipfile, entry, neededIndexes) {
    const kept = new Map();
    if (!entry || neededIndexes.size === 0) return kept;
    let maxNeeded = 0;
    for (const index of neededIndexes) maxNeeded = Math.max(maxNeeded, index);
    const maxChars = Math.min(MAX_CELL_CHARS, Math.floor(MAX_SHARED_STRING_CHARS / neededIndexes.size));
    const stream = await zipfile.openReadStreamPromise(entry);
    const decoder = new StringDecoder('utf8');
    let inflatedBytes = 0;
    let index = -1;
    let current = null;
    let inText = false;
    let inPhonetic = false;
    let done = false;
    const scanner = createXmlScanner({
        onOpen: (name) => {
            if (done) return;
            if (name === 'si') {
                index++;
                current = neededIndexes.has(index) ? '' : null;
            } else if (name === 'rPh') {
                inPhonetic = true;
            } else if (name === 't') {
                inText = true;
            }
        },
        onText: (text) => {
            if (!done && inText && !inPhonetic && current !== null) {
                current = appendCellText(current, text, maxChars);
            }
        },
        onClose: (name) => {
            if (done) return;
            if (name === 'si') {
                if (current !== null) kept.set(index, current);
                current = null;
                done = index >= maxNeeded;
            } else if (name === 'rPh') {
                inPhonetic = false;
            } else if (name === 't') {
                inText = false;
            }
        },
        onError: () => {
            done = true;
        }
    });
    for await (const chunk of stream) {
        inflatedBytes += chunk.length;
        if (inflatedBytes > MAX_SHARED_STRING_BYTES) return kept;
        scanner.write(decoder.write(chunk));
        if (done) return kept;
    }
    scanner.write(decoder.end());
    scanner.close();
    return kept;
}

/** 把流式解析到的原始单元格转成 SheetJS 兼容形状（供既有格式化逻辑复用） */
function toSheetCell(raw, options) {
    let cell;
    switch (raw.type) {
        case 's':
            // 共享字符串文本由调用方在读完 sharedStrings 后回填
            cell = { t: 's', v: decodeSpreadsheetText(raw.sharedText ?? '') };
            break;
        case 'inlineStr':
        case 'str':
            // saxes 已经把实体解码过，不能再解一次
            cell = { t: 's', v: decodeSpreadsheetText(raw.value) };
            break;
        case 'b':
            // 无值的布尔单元格不能当成 false
            cell = raw.value === '' ? { t: 'z' } : { t: 'b', v: raw.value === '1' || raw.value === 'true' };
            break;
        case 'e':
            cell = raw.value === '' ? { t: 'z' } : { t: 'e', v: raw.value };
            break;
        case 'd': {
            const serial = (Date.parse(raw.value) - EXCEL_EPOCH) / MILLIS_PER_DAY;
            cell = Number.isFinite(serial)
                ? { t: 'n', v: serial - (options.date1904 ? 1462 : 0) }
                : { t: 's', v: raw.value };
            break;
        }
        default: {
            if (raw.value === '') {
                // 只有样式、没有值的单元格（Excel 给整列设格式后的常态形态）。
                // 不能走 Number('') === 0 那条路，否则会凭空造出值为 0 的单元格。
                cell = { t: 'z' };
            } else {
                const numeric = Number(raw.value);
                cell = { t: 'n', v: Number.isFinite(numeric) ? numeric : raw.value };
            }
        }
    }
    if (raw.formula) cell.f = raw.formula;
    if (raw.styleIndex != null) {
        const numFmtId = options.cellFormats[Number(raw.styleIndex)];
        if (numFmtId !== undefined) {
            // 自定义格式优先，内置格式按 id 查固定表
            const resolved = options.numberFormats.get(numFmtId) ?? BUILTIN_NUMBER_FORMATS[numFmtId];
            if (resolved !== undefined) cell.z = resolved;
        }
    }
    const text = cellText(cell, options);
    if (text !== undefined) cell.w = text;
    return cell;
}

/**
 * 计算单元格的显示文本（即 SheetJS 的 cell.w）。
 *
 * 与渲染阶段 formatCellValue 的无 locale 分支等价：数值交给 SSF（它才能显式接
 * date1904，否则 1904 工作簿会把 1904-01-01 算成 1900-01-00），其余取原值。
 * 预置 w 之后，渲染阶段的 format_cell 见到它就原样返回，每个单元格只格式化一次。
 * @returns {string | undefined} undefined 表示算不出来，由调用方兜底
 */
function cellText(cell, { SSF, date1904 }) {
    switch (cell.t) {
        case 'n':
            if (!SSF?.format) return undefined;
            try {
                return String(SSF.format(cell.z ?? 'General', cell.v, { date1904: date1904 === true }) ?? '');
            } catch {
                // 畸形格式码（如 '0.00;0.00;0.00;@;@'）会让 SSF 抛错，交由兜底处理
                return undefined;
            }
        case 's':
            return cell.v ?? '';
        case 'b':
            return cell.v ? 'TRUE' : 'FALSE';
        case 'e':
            return cell.v ?? '';
        default:
            return undefined;
    }
}

/**
 * 把原始行材料变成 SheetJS 形状的 sheet。
 * 只有「有可见值」的单元格才写入，与全量路径「空值不出现在索引文本里」保持一致。
 *
 * 单元格文本在 toSheetCell 里预算成 w，渲染阶段的 format_cell 见到 w 直接返回，
 * 因此每个单元格只会被格式化一次。
 * @returns {object} sheet 对象（地址键 + '!ref'）
 */
function buildSheet(rawResult, options) {
    const { rows, declaredFirstColumn } = rawResult;
    const { maxRowsPerSheet: maxRows } = options;
    const cells = {};
    let keptRows = 0;
    let minRow = Infinity;
    let maxRow = -1;
    let minColumn = Infinity;
    let maxColumn = -1;

    for (const rawRow of rows) {
        if (keptRows >= maxRows) break;
        let rowHasValue = false;
        const rowCells = [];
        for (const raw of rawRow.cells) {
            const cell = toSheetCell(raw, options);
            // t==='z'（只有样式、没有值）不算有值
            if (cell.t === 'z') continue;
            // w 缺失说明这个单元格没算出来（例如 SSF 不可用、格式码畸形），
            // 此时用纯值兜底，不能直接当空值把整行内容丢掉。
            if (cell.w === undefined) cell.w = cell.v === undefined || cell.v === null ? '' : String(cell.v);
            if (cell.w === '') continue;
            rowHasValue = true;
            rowCells.push({ row: raw.row, column: raw.column, address: raw.address, cell });
        }
        if (!rowHasValue) continue;
        for (const entry of rowCells) {
            cells[entry.address] = entry.cell;
            minRow = Math.min(minRow, entry.row);
            maxRow = Math.max(maxRow, entry.row);
            minColumn = Math.min(minColumn, entry.column);
            maxColumn = Math.max(maxColumn, entry.column);
        }
        keptRows++;
    }

    const firstColumn = Math.min(minColumn, declaredFirstColumn ?? minColumn);
    const ref =
        maxRow >= 0 && Number.isFinite(firstColumn)
            ? `${encodeAddress(minRow, firstColumn)}:${encodeAddress(maxRow, maxColumn)}`
            : undefined;
    return ref ? { ...cells, '!ref': ref } : {};
}

/** 按工作簿顺序读样本，ZIP 中央目录的成员顺序可以与工作簿不同。 */
async function readWorksheets(zipfile, entries, targets, maxRowsPerSheet) {
    const worksheets = [];
    let remainingBytes = MAX_WORKSHEET_BYTES;
    let remainingCells = MAX_SAMPLE_CELLS;
    for (const { name, path } of targets) {
        if (remainingBytes <= 0 || remainingCells <= 0) break;
        const entry = entries.get(path);
        if (!entry) continue;
        try {
            const raw = await readWorksheetRaw(
                zipfile,
                entry,
                maxRowsPerSheet,
                remainingCells,
                Math.min(MAX_SHEET_BYTES, remainingBytes),
                (bytes) => {
                    remainingBytes -= bytes;
                }
            );
            remainingCells -= raw.keptCells;
            worksheets.push({ name, raw });
        } catch {
            // 单个 sheet 损坏时继续读取其他 sheet。
        }
    }
    return worksheets;
}

/**
 * 流式读取表格文件的样本行。
 *
 * 单元格文本在这里预算成 w，渲染阶段的 format_cell 见到 w 直接返回，
 * 因此每个单元格只会被格式化一次。
 * @param {string} filePath
 * @param {{ maxRowsPerSheet: number, maxChars?: number, SSF?: any }} options
 *   maxRowsPerSheet 控制单表的候选行数。实际解压字节和保留单元格另有全局预算。
 *   maxChars 是整份文件索引文本的字符预算，达到后停止构建后续 sheet。
 *   SSF 用于按工作簿的日期系统预算数值单元格的 w（ESM 命名空间导入拿不到，
 *   需从 xlsx 的 default 导出取）。缺失时数值退回纯值输出。
 * @returns {Promise<{ sheets: { name: string, sheet: object }[], sheetCount: number, date1904: boolean, unsupported: boolean }>}
 *   unsupported 为 true 表示这不是可识别的工作簿结构（例如 ods 改名成 xlsx），
 *   调用方应回落到全量解析，而不是把「空 sheets」当成解析成功。
 */
export async function readSpreadsheetSample(filePath, options) {
    if (!Number.isSafeInteger(options.maxRowsPerSheet) || options.maxRowsPerSheet < 1) {
        throw new RangeError('readSpreadsheetSample requires a positive integer maxRowsPerSheet');
    }
    const zipfile = await yauzl.openPromise(filePath, { autoClose: false });
    try {
        if (zipfile.entryCount > SPREADSHEET_MAX_ZIP_ENTRIES) {
            throw new Error('Spreadsheet ZIP contains too many entries');
        }
        const entries = new Map();
        for await (const entry of zipfile.eachEntry()) {
            if (!entries.has(entry.fileName)) entries.set(entry.fileName, entry);
        }
        return await sampleWorkbook(zipfile, entries, options);
    } finally {
        zipfile.close();
    }
}

async function sampleWorkbook(zipfile, entries, options) {
    const parts = await readWorkbookParts(zipfile, entries);
    const parsed = parseWorkbookParts(parts);
    const sheetCount = parsed.sheetTargets.length;
    if (sheetCount === 0) {
        return { sheets: [], sheetCount, date1904: parsed.date1904, unsupported: true };
    }

    const sharedOptions = {
        ...options,
        date1904: parsed.date1904,
        numberFormats: parsed.numberFormats,
        cellFormats: parsed.cellFormats
    };

    // 先收集受实际解压字节预算约束的样本，再统一解析它们引用的共享字符串。
    // XML 中的索引长度无法预测显示文本长度，只有解析后才应用字符预算。
    const worksheets = await readWorksheets(zipfile, entries, parsed.sheetTargets, options.maxRowsPerSheet);
    const neededSharedStrings = new Set();
    for (const { raw } of worksheets) {
        for (const row of raw.rows) {
            for (const cell of row.cells) {
                if (cell.type !== 's' || !/^\d+$/.test(cell.value)) continue;
                const index = Number(cell.value);
                if (!Number.isSafeInteger(index)) continue;
                cell.sharedIndex = index;
                neededSharedStrings.add(index);
            }
        }
    }

    const sharedStrings = await readSharedStrings(
        zipfile,
        entries.get(SHARED_STRINGS_ENTRY),
        neededSharedStrings
    ).catch(() => new Map());
    const sheets = [];
    let renderedChars = 0;
    const charBudget = options.maxChars ?? SPREADSHEET_DEFAULT_INDEX_CHARS;
    for (const { name, raw } of worksheets) {
        for (const row of raw.rows) {
            for (const cell of row.cells) {
                if (cell.sharedIndex !== undefined) cell.sharedText = sharedStrings.get(cell.sharedIndex);
            }
        }
        const sheet = buildSheet(raw, sharedOptions);
        sheets.push({ name, sheet });
        for (const [key, value] of Object.entries(sheet)) {
            if (key.startsWith('!')) continue;
            renderedChars += (value.w ?? '').length + 1;
        }
        if (renderedChars >= charBudget) break;
    }

    return { sheets, sheetCount, date1904: parsed.date1904, unsupported: false };
}
