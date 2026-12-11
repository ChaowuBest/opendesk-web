import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { extractText } from '../../../../main/applications/filemgr/parser/extract.js';
import { readSpreadsheetSample } from '../../../../main/applications/filemgr/parser/spreadsheet-sample.js';
import {
    SPREADSHEET_MAX_INFLATE_BYTES,
    measureSpreadsheetInflate
} from '../../../../main/applications/filemgr/parser/spreadsheet-limits.js';
import { inlineCell, worksheetXml, writeXlsx, deleteEntry } from './xlsxFixture.js';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'spreadsheet-stream-'));
test.after(() => fs.rmSync(directory, { recursive: true, force: true }));

let counter = 0;
const nextPath = () => path.join(directory, `book${counter++}.xlsx`);

const SAMPLE_LIMITS = { maxRowsPerSheet: 11 };
const sampleOptions = (overrides = {}) => ({
    maxRowsPerSheet: 11,
    // 测试里是 ESM 命名空间导入，拿不到 SSF；default 导出才有
    SSF: (XLSX as any).default?.SSF ?? XLSX.SSF,
    ...overrides
});

test('损坏的 sheet XML 不能让解析永久挂起', async () => {
    // saxes 对非法 XML 同步抛错，而抛错点在 stream 的 data 回调里：
    // 若不显式收进 Promise，extractText 会既不 resolve 也不 reject，
    // 索引队列会永久卡住，同时把未捕获异常抛给 worker。
    const file = writeXlsx(nextPath(), {
        sheets: [
            {
                name: 'S1',
                xml: worksheetXml(
                    '<row r="1">' +
                        inlineCell('A1', 'ok') +
                        '</row><row r="2"><c r="A2" t="inlineStr"><is><t>bad &nope; entity</t></is></c></row>'
                )
            }
        ]
    });

    const result = await extractText(file, { indexLimits: SAMPLE_LIMITS });
    // 已读到的行可以保留，但绝不能挂起，也不能把损坏内容当正常值输出
    assert.ok(result === null || !result.includes('&nope;'), `损坏实体不应原样输出，实际: ${JSON.stringify(result)}`);
});

test('跨 chunk 的多字节字符不会被解码成替换符', async () => {
    // zlib 的 chunk 边界不保证落在 UTF-8 字符边界，直接 chunk.toString('utf8')
    // 会在边界处把中文字符劈成两个 U+FFFD。
    // 文本要跨过多个 chunk（64KB 级），同时不超过单格字符上限，否则会被上限截断。
    const longText = '中'.repeat(6000);
    const file = writeXlsx(nextPath(), {
        sheets: [{ name: 'S1', xml: worksheetXml(`<row r="1">${inlineCell('A1', longText)}</row>`) }]
    });

    const sample = await readSpreadsheetSample(file, sampleOptions());
    const cellText = sample.sheets[0].sheet.A1?.w ?? '';
    assert.equal(cellText.length, longText.length, '文本长度不应因解码而改变');
    assert.equal(cellText.includes('\uFFFD'), false, '不应出现 U+FFFD 替换符');
    assert.equal(cellText, longText);
});

test('超长单元格文本被截断而不是整份读进内存', async () => {
    // 一个塞满大段文本的单元格会让拼接无限增长；摘要侧本来就只取每格几十字符，
    // 因此保留有限字符即可，不能把几十 MB 文本拼进内存。
    const huge = 'x'.repeat(3 * 1024 * 1024);
    const file = writeXlsx(nextPath(), {
        sheets: [{ name: 'S1', xml: worksheetXml(`<row r="1">${inlineCell('A1', huge)}</row>`) }]
    });

    const sample = await readSpreadsheetSample(file, sampleOptions());
    const cellText = sample.sheets[0].sheet.A1?.w ?? '';
    assert.ok(cellText.length > 0, '截断后仍应保留内容');
    assert.ok(cellText.length <= 64 * 1024, `单元格文本应被截断，实际 ${cellText.length} 字符`);
});

test('只有样式的空单元格不产生假的 0 值，也不占样本行', async () => {
    // Excel 给整列设数字/日期格式后，空单元格会写成只有 s 属性的 <c/>。
    // 这类单元格没有值，不能变成 0，也不能被当成"有内容"的行。
    const file = writeXlsx(nextPath(), {
        sheets: [
            {
                name: 'S1',
                xml: worksheetXml(
                    '<row r="1">' +
                        inlineCell('A1', '表头') +
                        inlineCell('B1', '日期') +
                        '</row>' +
                        '<row r="2"><c r="A2" s="1"/><c r="B2" s="1"/></row>' +
                        '<row r="3">' +
                        inlineCell('A3', '真实数据') +
                        '<c r="B3"><v>46320</v></c>' +
                        '</row>',
                    { dimension: 'A1:B3' }
                )
            }
        ],
        styles:
            '<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs>' +
            '</styleSheet>'
    });

    const sampled = await extractText(file, { indexLimits: SAMPLE_LIMITS });
    assert.equal(sampled, '1\t表头\t日期\n3\t真实数据\t46320');
});

test('inlineStr 与 str 文本不做二次反转义', async () => {
    // saxes 已经把实体解码过一次；再调一次 unescapeXml 会把用户写的 "a&amp;b"
    // 变成 "a&b"，与共享字符串路径（不二次解码）不一致。
    const file = writeXlsx(nextPath(), {
        sheets: [
            {
                name: 'S1',
                xml: worksheetXml(`<row r="1">${inlineCell('A1', 'a&amp;amp;b &amp;lt;x&amp;gt;')}</row>`)
            }
        ]
    });

    const sampled = await extractText(file, { indexLimits: SAMPLE_LIMITS });
    assert.equal(sampled, '1\ta&amp;b &lt;x&gt;');
});

test('空白行之后仍能取到预算内的第一行内容', async () => {
    const file = writeXlsx(nextPath(), {
        sheets: [
            {
                name: 'Rows',
                xml: worksheetXml(
                    '<row r="1"/><row r="2"><c r="A2" s="1"/></row>' +
                        '<row r="3">' +
                        inlineCell('A3', 'visible') +
                        '</row>'
                )
            }
        ]
    });
    assert.equal(await extractText(file, { indexLimits: { maxRowsPerSheet: 1 } }), '3\tvisible');
});

test('样本按工作簿顺序输出，包括编号超过个位数的工作表', async () => {
    const file = writeXlsx(nextPath(), {
        sheets: Array.from({ length: 11 }, (_, index) => ({
            name: `S${index + 1}`,
            xml: worksheetXml(`<row r="1">${inlineCell('A1', 'value')}</row>`)
        }))
    });
    const sample = await readSpreadsheetSample(file, sampleOptions());
    assert.deepEqual(
        sample.sheets.map(({ name }) => name),
        Array.from({ length: 11 }, (_, index) => `S${index + 1}`)
    );
});

test('前一张表的空共享字符串不会耗尽后一张表的采样预算', async () => {
    const file = writeXlsx(nextPath(), {
        sheets: [
            { name: 'Empty', xml: worksheetXml('<row r="1"><c r="A1" t="s"><v>0</v></c></row>') },
            { name: 'Visible', xml: worksheetXml('<row r="1"><c r="A1" t="s"><v>1</v></c></row>') }
        ],
        sharedStrings: '<sst><si><t></t></si><si><t>visible</t></si></sst>'
    });
    const sample = await readSpreadsheetSample(file, sampleOptions({ maxChars: 2 }));
    assert.equal(sample.sheets[1].sheet.A1?.w, 'visible');
});

test('富文本样本保留 CDATA 中的文字', async () => {
    const file = writeXlsx(nextPath(), {
        sheets: [{ name: 'Text', xml: worksheetXml(`<row r="1">${inlineCell('A1', '<![CDATA[a & b]]>')}</row>`) }]
    });
    assert.equal(await extractText(file, { indexLimits: SAMPLE_LIMITS }), '1\ta & b');
});

test('流式样本与全量读取一样只解码一次 OOXML 字符转义', async () => {
    const file = writeXlsx(nextPath(), {
        sheets: [
            {
                name: 'Cells',
                xml: worksheetXml(`<row r="1">${inlineCell('A1', '_x0041_ _x005F_x0042_')}</row>`)
            }
        ]
    });
    assert.equal(await extractText(file), '1\tA _x0042_');
    assert.equal(await extractText(file, { indexLimits: SAMPLE_LIMITS }), '1\tA _x0042_');
});

test('ISO 日期单元格在流式样本中沿用工作表的日期格式', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
        workbook,
        XLSX.utils.aoa_to_sheet([[new Date('2026-12-11T12:00:00Z')]], { cellDates: true }),
        'Dates'
    );
    const file = nextPath();
    XLSX.writeFile(workbook, file, { cellDates: true });
    assert.equal(await extractText(file), '1\t12/11/26');
    assert.equal(await extractText(file, { indexLimits: SAMPLE_LIMITS }), '1\t12/11/26');
});

test('空共享字符串所在行可以让位给同表的下一条数据', async () => {
    const file = writeXlsx(nextPath(), {
        sheets: [
            {
                name: 'Rows',
                xml: worksheetXml(
                    '<row r="1"><c r="A1" t="s"><v>0</v></c></row>' + '<row r="2"><c r="A2" t="s"><v>1</v></c></row>'
                )
            }
        ],
        sharedStrings: '<sst><si><t></t></si><si><t>visible</t></si></sst>'
    });
    assert.equal(await extractText(file, { indexLimits: { maxRowsPerSheet: 1 } }), '2\tvisible');
});

test('有字符预算的多表样本保留第一张表的标题', async () => {
    const file = writeXlsx(nextPath(), {
        sheets: ['First', 'Second'].map((name) => ({
            name,
            xml: worksheetXml(`<row r="1">${inlineCell('A1', 'abcdefghijklmnop')}</row>`)
        }))
    });
    const result = await extractText(file, { indexLimits: { maxRowsPerSheet: 1, maxChars: 12 } });
    assert.equal(result, '[First]\n1\tab');
});

test('缺少 r 属性的单元格按递增列号排列，不互相覆盖', async () => {
    // ECMA-376 里 c/@r 是可选的（顺序紧邻前一个单元格）。
    // 一律回落到第 0 列会让后一个覆盖前一个，静默丢数据。
    const file = writeXlsx(nextPath(), {
        sheets: [
            {
                name: 'S1',
                xml: worksheetXml(
                    '<row r="1"><c t="inlineStr"><is><t>甲</t></is></c><c t="inlineStr"><is><t>乙</t></is></c>' +
                        '<c t="inlineStr"><is><t>丙</t></is></c></row>'
                )
            }
        ]
    });

    const sampled = await extractText(file, { indexLimits: SAMPLE_LIMITS });
    assert.equal(sampled, '1\t甲\t乙\t丙');
});

test('workbook 引用了缺失的 sheet 时，只跳过该 sheet 而不是丢整本内容', async () => {
    const file = writeXlsx(nextPath(), {
        sheets: [
            { name: 'Keep', xml: worksheetXml(`<row r="1">${inlineCell('A1', '甲')}</row>`) },
            { name: 'Gone', xml: worksheetXml(`<row r="1">${inlineCell('A1', '丙')}</row>`) }
        ]
    });
    deleteEntry(file, 'xl/worksheets/sheet2.xml');

    const sampled = await extractText(file, { indexLimits: SAMPLE_LIMITS });
    assert.ok(sampled !== null, '缺失一个 sheet 不应让整本内容消失');
    assert.match(sampled, /甲/);
    assert.doesNotMatch(sampled, /丙/);
});

test('缺少 xl/workbook.xml 的 zip 回落到全量解析，不静默产出空内容', async () => {
    // 真实的 ods 被改名成 .xlsx 时，zip 里没有 OOXML 结构，
    // SheetJS 靠内容嗅探仍能解析；流式路径不能用"空 sheets"冒充成功。
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
        workbook,
        XLSX.utils.aoa_to_sheet([
            ['甲', '乙'],
            [1, 2]
        ]),
        'Sheet1'
    );
    const odsPath = path.join(directory, `real${counter++}.ods`);
    XLSX.writeFile(workbook, odsPath, { bookType: 'ods' });
    const renamed = nextPath();
    fs.copyFileSync(odsPath, renamed);

    const indexed = await extractText(renamed, { indexLimits: SAMPLE_LIMITS });
    const full = await extractText(renamed);
    assert.ok(indexed !== null && indexed.trim() !== '', `索引读取不应返回空内容，实际: ${JSON.stringify(indexed)}`);
    assert.match(indexed, /甲/);
    assert.match(full, /甲/);
});

test('sharedStrings 只建样本引用到的字符串，不随手把整表建成内存数组', async () => {
    // 实测（sst 29.6MB / 30 万个字符串）：
    //   全量建成 string[] 的峰值 RSS 增量 101MB；
    //   只保留被引用索引时约 3MB，与表的总字符串数脱钩。
    // 索引 11 行只引用一个字符串，却要为整张表付出上百 MB 是这里要防的。
    const count = 300000;
    const parts = [];
    for (let index = 0; index < count; index++) parts.push(`<si><t>s${index}-${'y'.repeat(80)}</t></si>`);
    const sharedStrings = `<?xml version="1.0"?><sst>${parts.join('')}</sst>`;
    const file = writeXlsx(nextPath(), {
        sheets: [
            {
                name: 'S1',
                // 只引用最后一个字符串，证明不需要把前面 30 万个都留在内存里
                xml: worksheetXml(`<row r="1"><c r="A1" t="s"><v>${count - 1}</v></c></row>`)
            }
        ],
        sharedStrings
    });

    global.gc?.();
    const before = process.memoryUsage().rss;
    let peak = before;
    const timer = setInterval(() => {
        peak = Math.max(peak, process.memoryUsage().rss);
    }, 3);
    const sample = await readSpreadsheetSample(file, sampleOptions());
    clearInterval(timer);
    peak = Math.max(peak, process.memoryUsage().rss);

    assert.equal(sample.sheets[0].sheet.A1?.w, `s${count - 1}-${'y'.repeat(80)}`);
    const growth = peak - before;
    const budget = 30 * 1024 * 1024;
    assert.ok(growth < budget, `sharedStrings 峰值增量 ${(growth / 1024 / 1024).toFixed(1)}MB 超过 30MB`);
});

test('索引路径不被声明解压体积拦住：行预算已经限定了读取量', async () => {
    // 文件整体解压后 60MB（超预算），但样本只需要前几行。
    // 声明体积超限不应让索引直接失明。
    const rows = [];
    for (let row = 1; row <= 40000; row++) {
        rows.push(`<row r="${row}">${inlineCell(`A${row}`, `第${row}行${'z'.repeat(200)}`)}</row>`);
    }
    const file = writeXlsx(nextPath(), { sheets: [{ name: 'S1', xml: worksheetXml(rows.join('')) }] });

    const sampled = await extractText(file, { indexLimits: SAMPLE_LIMITS });
    assert.ok(sampled !== null && sampled !== '', '索引读取不应因为声明体积超预算而失明');
    assert.match(sampled, /第1行/);
    // 行数受预算约束，不应把 4 万行全吐出来
    assert.equal(sampled.split('\n').length, SAMPLE_LIMITS.maxRowsPerSheet);
});

test('工具读取（无行预算）仍对超过解压预算的表格给出明确结果而不是静默 null', async () => {
    // 造一个解压后确实超过 50MB 的工作簿：单 sheet 4 万行 × 200 字符 ≈ 60MB
    const rows = [];
    for (let row = 1; row <= 200000; row++) {
        rows.push(`<row r="${row}">${inlineCell(`A${row}`, `第${row}行${'z'.repeat(240)}`)}</row>`);
    }
    const file = writeXlsx(nextPath(), { sheets: [{ name: 'S1', xml: worksheetXml(rows.join('')) }] });
    const measured = await measureSpreadsheetInflate(file);
    assert.ok(
        measured.inflatedBytes > SPREADSHEET_MAX_INFLATE_BYTES,
        `样本解压体积 ${(measured.inflatedBytes / 1024 / 1024).toFixed(1)}MB 应超过预算`
    );

    // 超预算时返回 null（文件名索引兜底），保证不会把 worker 读爆
    assert.equal(await extractText(file), null);
    // 但索引路径仍能拿到表头级别的样本
    const sampled = await extractText(file, { indexLimits: SAMPLE_LIMITS });
    assert.match(sampled, /第1行/);
});

test('zip 内 entry 数量过多时不会因为逐个打开而失去边界', async () => {
    // 一个 sheet 打开一次 zip 并遍历中央目录，N 个 sheet 就是 N 次全目录扫描。
    // 极端工作簿（几十个 sheet）会被这层放大成 O(N^2)。
    const sheets = [];
    for (let index = 0; index < 30; index++) {
        sheets.push({
            name: `S${index}`,
            xml: worksheetXml(`<row r="1">${inlineCell('A1', `表${index}`)}</row>`)
        });
    }
    const file = writeXlsx(nextPath(), { sheets });

    const started = Date.now();
    const sampled = await extractText(file, { indexLimits: SAMPLE_LIMITS });
    const elapsed = Date.now() - started;

    assert.match(sampled, /\[S0\]/);
    assert.match(sampled, /\[S29\]/);
    // 30 个 sheet 的小工作簿不该花掉几百毫秒
    assert.ok(elapsed < 2000, `30 个 sheet 用了 ${elapsed}ms`);
});

test('样式表无法解析时数值单元格不能整行丢失', async () => {
    // styles.xml 缺失/超限时拿不到数字格式码，单元格的 w 算不出来。
    // 此时必须按 General 兜底输出数值，而不是把整行当成空行丢掉。
    const file = writeXlsx(nextPath(), {
        sheets: [
            {
                name: 'S1',
                // s="1" 指向 styles.xml 里的第二项，这里故意不提供 styles
                xml: worksheetXml(`<row r="1"><c r="A1" s="1"><v>42</v></c></row>`)
            }
        ]
    });

    assert.equal(await extractText(file, { indexLimits: SAMPLE_LIMITS }), '1\t42');
});

test('内置数字格式按 id 解析，日期不退化成一串数字', async () => {
    // numFmtId=14（内置日期格式）在 styles.xml 里只给 id、不给 formatCode。
    // 查不到内置表时会被当成 General，索引里就只剩 46320 这样的裸序列值。
    const file = writeXlsx(nextPath(), {
        sheets: [{ name: 'S1', xml: worksheetXml(`<row r="1"><c r="A1" s="1"><v>46320</v></c></row>`) }],
        styles:
            '<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs>' +
            '</styleSheet>'
    });

    const sampled = await extractText(file, { indexLimits: SAMPLE_LIMITS });
    assert.doesNotMatch(sampled, /46320/, '内置日期格式不能退化成一串序列值');
    // 内置格式 14 是 m/d/yy，46320 对应 2026-10-25
    assert.match(sampled, /10\/25\/26/);
});

test('共享字符串索引越界时只丢该单元格，不影响同表其他行', async () => {
    const file = writeXlsx(nextPath(), {
        sheets: [
            {
                name: 'S1',
                xml: worksheetXml(
                    '<row r="1"><c r="A1" t="s"><v>999</v></c></row>' + `<row r="2">${inlineCell('A2', '正常行')}</row>`
                )
            }
        ],
        sharedStrings: '<?xml version="1.0"?><sst><si><t>唯一</t></si></sst>'
    });

    assert.equal(await extractText(file, { indexLimits: SAMPLE_LIMITS }), '2\t正常行');
});

test('注音 rPh 不混进单元格文本', async () => {
    // 日文表格常见 <rPh>（假名注音）：它是注音而非正文，拼进去会污染内容。
    // 共享字符串与 inlineStr 两条路径都会遇到。
    const sharedStrings =
        '<?xml version="1.0"?><sst>' +
        '<si><r><t>漢字</t></r><rPh sb="0" eb="2"><t>かんじ</t></rPh></si>' +
        '<si><t>普通</t></si>' +
        '</sst>';
    const file = writeXlsx(nextPath(), {
        sheets: [
            {
                name: 'S1',
                xml: worksheetXml(
                    '<row r="1">' +
                        '<c r="A1" t="s"><v>0</v></c>' +
                        '<c r="B1" t="s"><v>1</v></c>' +
                        '<c r="C1" t="inlineStr"><is><r><t>漢字</t></r><rPh sb="0" eb="2"><t>かんじ</t></rPh></is></c>' +
                        '</row>'
                )
            }
        ],
        sharedStrings
    });

    assert.equal(await extractText(file, { indexLimits: SAMPLE_LIMITS }), '1\t漢字\t普通\t漢字');
});

test('超量 cellXfs 只保留有限条样式，内存不随条目数膨胀', async () => {
    // cellXfs 条目数只受 styles.xml 体积约束，畸形文件可以有几十万条。
    // 条目本身很小（单条约 18 字节），所以「文件没超读入上限」并不代表数组安全：
    // 全量累积会让指针数组和解析中间态一起膨胀。这里只保留有限条。
    //
    // 断言用可观测行为而非 RSS 阈值：把日期格式放在第 8193 条之后，
    // 该样式索引超出保留范围，单元格应退回纯值输出而不是被格式化成日期。
    const padding = Array.from({ length: 9000 }, () => '<xf numFmtId="0"/>').join('');
    const styles =
        '<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        `<cellXfs count="9001">${padding}<xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>`;
    const file = writeXlsx(nextPath(), {
        sheets: [{ name: 'S1', xml: worksheetXml('<row r="1"><c r="A1" s="9000"><v>46320</v></c></row>') }],
        styles
    });

    const sampled = await extractText(file, { indexLimits: SAMPLE_LIMITS });
    // 第 9000 号样式超出保留上限，格式码不可用 → 输出裸值
    assert.equal(sampled, '1	46320');
});
