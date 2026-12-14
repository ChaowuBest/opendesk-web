import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import AdmZip from 'adm-zip';
import * as XLSX from 'xlsx';
import { extractText } from '../../../../main/applications/filemgr/parser/extract.js';
import { parseAndChunk } from '../../../../main/applications/filemgr/parser/index.js';
import {
    SPREADSHEET_MAX_INFLATE_BYTES,
    measureSpreadsheetInflate
} from '../../../../main/applications/filemgr/parser/spreadsheet-limits.js';
import { readSpreadsheetSample } from '../../../../main/applications/filemgr/parser/spreadsheet-sample.js';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'spreadsheet-budget-'));
test.after(() => fs.rmSync(directory, { recursive: true, force: true }));

let counter = 0;
function save(workbook, extension = 'xlsx') {
    const file = path.join(directory, `book${counter++}.${extension}`);
    XLSX.writeFile(workbook, file);
    return file;
}

/** 构造一个解压后体积确定超过预算的 xlsx：单个 sheet XML 里塞满重复内容 */
function oversizedWorkbook(contentBytes) {
    const inline = 'x'.repeat(200);
    const rows = Math.ceil(contentBytes / (inline.length * 4));
    const rowsXml = [];
    for (let row = 1; row <= rows; row++) {
        rowsXml.push(
            `<row r="${row}">` +
                ['A', 'B', 'C', 'D']
                    .map((column) => `<c r="${column}${row}" t="inlineStr"><is><t>${inline}</t></is></c>`)
                    .join('') +
                '</row>'
        );
    }
    const sheetXml =
        '<?xml version="1.0"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        `<sheetData>${rowsXml.join('')}</sheetData></worksheet>`;

    const zip = new AdmZip();
    zip.addFile(
        '[Content_Types].xml',
        Buffer.from(
            '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
                '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
                '<Default Extension="xml" ContentType="application/xml"/>' +
                '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
                '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
                '</Types>'
        )
    );
    zip.addFile(
        '_rels/.rels',
        Buffer.from(
            '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
                '</Relationships>'
        )
    );
    zip.addFile(
        'xl/workbook.xml',
        Buffer.from(
            '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
                '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'
        )
    );
    zip.addFile(
        'xl/_rels/workbook.xml.rels',
        Buffer.from(
            '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
                '</Relationships>'
        )
    );
    zip.addFile('xl/worksheets/sheet1.xml', Buffer.from(sheetXml));
    const file = path.join(directory, `oversized${counter++}.xlsx`);
    zip.writeZip(file);
    return file;
}

test('inflate budget measures declared sizes without inflating sheet data', async () => {
    const file = oversizedWorkbook(SPREADSHEET_MAX_INFLATE_BYTES * 2);
    const measured = await measureSpreadsheetInflate(file);
    assert.ok(measured, 'a valid xlsx must be measurable');
    assert.ok(
        measured.inflatedBytes > SPREADSHEET_MAX_INFLATE_BYTES,
        `declared inflate ${measured.inflatedBytes} should exceed the budget`
    );
    assert.equal(measured.exceedsBudget, true);
});

test('a workbook below the budget is not reported as exceeding it', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
        workbook,
        XLSX.utils.aoa_to_sheet([
            ['a', 'b'],
            [1, 2]
        ]),
        'Small'
    );
    const file = save(workbook);
    const measured = await measureSpreadsheetInflate(file);
    assert.equal(measured.exceedsBudget, false);
});

test('非表格文件不参与解压预算', async () => {
    const file = path.join(directory, 'notes.txt');
    fs.writeFileSync(file, 'plain text');
    assert.equal(await extractText(file), 'plain text');
});

test('超过解压预算的表格：工具读取放弃内容，索引读取仍给样本', async () => {
    const file = oversizedWorkbook(SPREADSHEET_MAX_INFLATE_BYTES * 2);
    // 工具读取会把整表读进内存，超预算时必须放弃（上层退化为文件名索引）
    assert.equal(await extractText(file), null, 'content extraction must be skipped');

    // 索引读取走流式，读取量由行预算约束，不该因为声明体积超限而失明：
    // 解压后 100MB+ 的表格在这里也只读到样本行，产出摘要而不是空手而归。
    const sampled = await extractText(file, { indexLimits: { maxRowsPerSheet: 11 } });
    assert.match(sampled, /^1\tx/);
    assert.equal(sampled.split('\n').length, 11);

    const indexed = await parseAndChunk(file, { level: 'structured' });
    assert.equal(indexed.chunk_type, 'abstract');
    assert.equal(indexed.chunks.length, 1);
    assert.match(indexed.chunks[0].text, /^列名: \[/);

    // semantic 与 basic 同样不能退化成读全表
    assert.equal((await parseAndChunk(file, { level: 'semantic' })).chunk_type, 'abstract');
});

test('streaming sample output matches full extraction for the indexed row window', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
        workbook,
        {
            A1: { t: 's', v: '名称' },
            B1: { t: 's', v: '金额' },
            C1: { t: 'n', v: 46320, z: 'yyyy-mm-dd' },
            A2: { t: 's', v: '苹果' },
            B2: { t: 'n', v: 1234.5, z: '#,##0.00' },
            A3: { t: 's', v: '香蕉' },
            B3: { t: 'n', v: 0.5, z: '0.00%' },
            A4: { t: 's', v: '樱桃' },
            B4: { t: 'n', v: 6, f: '2*3', z: '0.00' },
            '!ref': 'A1:C4'
        },
        'Fmt'
    );
    const file = save(workbook);

    const full = await extractText(file);
    const sampled = await extractText(file, { indexLimits: { maxRowsPerSheet: 11 } });
    // 索引路径本就省略行尾空列，全量结果按同样规则归一后应逐字节一致
    const normalized = full
        .split('\n')
        .map((line) => line.replace(/\t+$/, ''))
        .join('\n');
    assert.equal(sampled, normalized);
    assert.match(sampled, /1\t名称\t金额\t2026-10-25/);
    assert.match(sampled, /3\t香蕉\t50\.00%/);
});

test('streaming sample keeps sparse row numbers and left gaps', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
        workbook,
        { B3: { t: 's', v: 'first' }, D3: { t: 'n', v: 0 }, '!ref': 'B3:D3' },
        'Sparse'
    );
    const file = save(workbook);
    assert.equal(await extractText(file, { indexLimits: { maxRowsPerSheet: 11 } }), '3\tfirst\t\t0');
});

test('indexing a 1904 workbook through the streaming path keeps the 1904 date system', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, { A1: { t: 'n', v: 0, z: 'yyyy-mm-dd' }, '!ref': 'A1' }, 'D1904');
    workbook.Workbook = { WBProps: { date1904: true } };
    const file = save(workbook);

    assert.equal(await extractText(file), '1\t1904-01-01');
    assert.equal(await extractText(file, { indexLimits: { maxRowsPerSheet: 11 } }), '1\t1904-01-01');
});

test('the row budget actually bounds how much of a sheet is read', async () => {
    const workbook = XLSX.utils.book_new();
    const rows = [];
    for (let row = 1; row <= 500; row++) rows.push([`r${row}`, row]);
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Long');
    const file = save(workbook);

    const sample = await readSpreadsheetSample(file, {
        maxRowsPerSheet: 3,
        SSF: (XLSX as any).default?.SSF ?? XLSX.SSF
    });
    assert.equal(sample.sheets.length, 1);
    assert.equal(sample.sheets[0].sheet['!ref'], 'A1:B3');
    assert.equal(Object.keys(sample.sheets[0].sheet).filter((key) => !key.startsWith('!')).length, 6);
});

test('a missing row budget fails loudly instead of reading the whole sheet', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['a']]), 'One');
    const file = save(workbook);
    await assert.rejects(
        readSpreadsheetSample(file, {
            SSF: (XLSX as any).default?.SSF ?? XLSX.SSF
        }),
        /maxRowsPerSheet/
    );
});

test('empty rows do not consume the row budget nor accumulate cells', async () => {
    const workbook = XLSX.utils.book_new();
    const rows = [['header'], [], [], [], ['kept'], [], ['also-kept']];
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Gaps');
    const file = save(workbook);

    const sample = await readSpreadsheetSample(file, {
        maxRowsPerSheet: 2,
        SSF: (XLSX as any).default?.SSF ?? XLSX.SSF
    });
    const sheet = sample.sheets[0].sheet;
    // 两行预算都应落在有内容的行上：第 1 行表头与第 5 行 kept
    assert.deepEqual(
        Object.keys(sheet)
            .filter((key) => !key.startsWith('!'))
            .sort(),
        ['A1', 'A5']
    );
    assert.equal(sheet['!ref'], 'A1:A5');
});
