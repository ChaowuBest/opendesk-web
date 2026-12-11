/**
 * 测试用的最小 xlsx/zip 构造工具。
 *
 * 现有用例都用 XLSX.writeFile 生成"干净"工作簿，覆盖不到真实世界里那些
 * 由 Excel/WPS 写出的畸形形态（带样式的空单元格、缺 r 属性的 c、跨 chunk
 * 的长文本、损坏的 XML）。这些形态是索引路径崩溃/静默丢数据的直接来源，
 * 因此需要能手工拼装 sheet XML 的能力。
 */

import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';

const CONTENT_TYPES =
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '</Types>';

const ROOT_RELS =
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';

/** 把 worksheet 的 sheetData 内容包成完整的 worksheet XML */
export function worksheetXml(sheetData, { dimension } = {}) {
    const dimensionXml = dimension ? `<dimension ref="${dimension}"/>` : '';
    return (
        '<?xml version="1.0"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        dimensionXml +
        `<sheetData>${sheetData}</sheetData>` +
        '</worksheet>'
    );
}

/** 生成一个 inlineStr 单元格 */
export function inlineCell(address, text, { styleIndex } = {}) {
    const s = styleIndex === undefined ? '' : ` s="${styleIndex}"`;
    return `<c r="${address}"${s} t="inlineStr"><is><t>${text}</t></is></c>`;
}

/**
 * 构造 xlsx 文件。
 * @param {string} filePath
 * @param {{
 *   sheets?: { name: string, xml: string }[],
 *   sharedStrings?: string,
 *   styles?: string
 * }} options
 */
export function writeXlsx(filePath, options = {}) {
    const { sheets = [], sharedStrings, styles } = options;

    const zip = new AdmZip();
    zip.addFile('[Content_Types].xml', Buffer.from(CONTENT_TYPES));
    zip.addFile('_rels/.rels', Buffer.from(ROOT_RELS));

    const sheetTags = sheets
        .map((sheet, index) => `<sheet name="${sheet.name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
        .join('');
    zip.addFile(
        'xl/workbook.xml',
        Buffer.from(
            '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
                `<sheets>${sheetTags}</sheets></workbook>`
        )
    );

    const rels = sheets
        .map(
            (sheet, index) =>
                `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`
        )
        .join('');
    zip.addFile(
        'xl/_rels/workbook.xml.rels',
        Buffer.from(
            '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
                `${rels}</Relationships>`
        )
    );

    sheets.forEach((sheet, index) => {
        zip.addFile(`xl/worksheets/sheet${index + 1}.xml`, Buffer.from(sheet.xml));
    });
    if (sharedStrings) zip.addFile('xl/sharedStrings.xml', Buffer.from(sharedStrings));
    if (styles) zip.addFile('xl/styles.xml', Buffer.from(styles));

    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    zip.writeZip(filePath);
    return filePath;
}

/** 从已有 xlsx 中删掉某个 entry，用于构造"引用存在但文件缺失"的工作簿 */
export function deleteEntry(filePath, entryName) {
    const zip = new AdmZip(filePath);
    zip.deleteFile(entryName);
    zip.writeZip(filePath);
    return filePath;
}
