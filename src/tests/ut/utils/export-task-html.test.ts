import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { jest } from '@jest/globals';
import { inlineTaskExportHtmlFonts, saveTaskExportHtml } from '../../../main/utils/export-html-writer.js';

describe('saveTaskExportHtml', () => {
    let tempDir: string;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'od-export-'));
    });

    afterEach(() => {
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('把字体 file:// URL 内联为 data URI 后写盘', async () => {
        const fontPath = path.join(tempDir, 'MapleMono.woff2');
        fs.writeFileSync(fontPath, Buffer.from([1, 2, 3, 4]));
        const fontUrl = pathToFileURL(fontPath).href;
        const html = `<html><style>@font-face { src: url(${fontUrl}) }</style></html>`;
        const target = path.join(tempDir, 'out', 'task.html');

        await saveTaskExportHtml(target, html, [fontUrl]);

        const written = fs.readFileSync(target, 'utf-8');
        expect(written).toContain('data:font/woff2;base64,');
        expect(written).not.toContain(fontUrl);
    });

    test('无法解析的字体 URL 保持原样', async () => {
        // 实现对无法内联的字体 URL 会 console.warn 提示，该降级路径正是本用例验证的行为
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const html = `<html><style>@font-face { src: url(https://fonts.example.com/a.woff2) }</style></html>`;
            const target = path.join(tempDir, 'task.html');

            await saveTaskExportHtml(target, html, ['https://fonts.example.com/a.woff2']);

            const written = fs.readFileSync(target, 'utf-8');
            expect(written).toContain('https://fonts.example.com/a.woff2');
            expect(written).not.toContain('data:');
        } finally {
            warnSpy.mockRestore();
        }
    });

    test('fontUrls 缺省或非数组时不影响写盘', async () => {
        const target = path.join(tempDir, 'task.html');
        await saveTaskExportHtml(target, '<html></html>', undefined);
        expect(fs.readFileSync(target, 'utf-8')).toBe('<html></html>');
    });

    test('非法参数抛出错误', async () => {
        await expect(saveTaskExportHtml('', '<html></html>', [])).rejects.toThrow('invalid export file path');
        await expect(saveTaskExportHtml(path.join(tempDir, 'a.html'), '', [])).rejects.toThrow('invalid export html');
        expect(() => inlineTaskExportHtmlFonts('', [])).toThrow('invalid export html');
    });

    test('inlineTaskExportHtmlFonts 直接返回内联后的 HTML 而不写盘', () => {
        const fontPath = path.join(tempDir, 'InlineOnly.woff2');
        fs.writeFileSync(fontPath, Buffer.from([9, 8, 7]));
        const fontUrl = pathToFileURL(fontPath).href;
        const result = inlineTaskExportHtmlFonts(`<style>src:url(${fontUrl})</style>`, [fontUrl]);
        expect(result).toContain('data:font/woff2;base64,');
        expect(result).not.toContain(fontUrl);
    });
});
