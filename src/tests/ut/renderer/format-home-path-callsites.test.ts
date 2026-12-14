import { describe, expect, test } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * `formatHomePath(target, homePath)` 的第二个参数是必填的（家目录由调用方显式传入）。
 * TS 文件漏传会有编译错误，但 renderer 里还有 .js 调用点——漏传时函数会静默退回
 * 「不做简化」，界面上看不出异常，所以这里用源码扫描兜住这一类遗漏。
 */
const RENDERER_ROOT = fileURLToPath(new URL('../../../renderer/', import.meta.url));

function listSourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'node_modules') continue;
            out.push(...listSourceFiles(full));
        } else if (/\.(ts|js)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
            out.push(full);
        }
    }
    return out;
}

/**
 * 把「行首注释」整行换成等长空白再扫描：注释里提到 `formatHomePath(x)` 不该被当成调用，
 * 而等长替换保证下标（进而行号）与原始源码一一对应。行尾注释不动——真要误报，
 * 报错信息里带着原文，改注释即可，比误删代码安全。
 */
function maskLeadingCommentLines(source: string): string {
    return source
        .split('\n')
        .map((line) => (/^\s*(\/\/|\*|\/\*)/.test(line) ? ' '.repeat(line.length) : line))
        .join('\n');
}

/** 取出 `source` 中每个 `formatHomePath(` 调用的参数列表（按顶层逗号切分）与起始行号。 */
function findCalls(source: string): Array<{ args: string[]; line: number }> {
    const needle = 'formatHomePath(';
    const calls: Array<{ args: string[]; line: number }> = [];
    let from = 0;
    while (true) {
        const start = source.indexOf(needle, from);
        if (start === -1) break;
        // 跳过函数声明本身（`function formatHomePath(` / `export function formatHomePath(`）
        if (!/function\s+$/.test(source.slice(Math.max(0, start - 40), start))) {
            let depth = 0;
            let end = -1;
            for (let i = start + needle.length - 1; i < source.length; i++) {
                const ch = source[i];
                if (ch === '(') depth++;
                else if (ch === ')') {
                    depth--;
                    if (depth === 0) {
                        end = i;
                        break;
                    }
                }
            }
            if (end !== -1) {
                const inner = source.slice(start + needle.length, end);
                const args: string[] = [];
                let current = '';
                let nested = 0;
                for (const ch of inner) {
                    if (ch === '(' || ch === '[' || ch === '{') nested++;
                    else if (ch === ')' || ch === ']' || ch === '}') nested--;
                    if (ch === ',' && nested === 0) {
                        args.push(current.trim());
                        current = '';
                        continue;
                    }
                    current += ch;
                }
                args.push(current.trim());
                calls.push({ args, line: source.slice(0, start).split('\n').length });
            }
        }
        from = start + needle.length;
    }
    return calls;
}

describe('formatHomePath 调用点', () => {
    test('每个调用点都显式传入家目录（第二个参数）', () => {
        const offenders: string[] = [];
        let callCount = 0;
        for (const file of listSourceFiles(RENDERER_ROOT)) {
            const source = fs.readFileSync(file, 'utf8');
            if (!source.includes('formatHomePath(')) continue;
            if (file.endsWith(path.join('utils', 'format.ts'))) continue;
            const calls = findCalls(maskLeadingCommentLines(source));
            callCount += calls.length;
            for (const { args, line } of calls) {
                const missing = args.length !== 2 || args.some((arg) => arg === '');
                // 显式传 undefined/null 与漏传等价：函数会静默退回「不做简化」
                const placebo = args[1] === 'undefined' || args[1] === 'null';
                if (missing || placebo) {
                    const relative = path.relative(RENDERER_ROOT, file);
                    offenders.push(`${relative}:${line} formatHomePath(${args.join(', ')})`);
                }
            }
        }
        // 防止扫描失效（路径改了、正则匹配不到）时用例变成空跑
        expect(callCount).toBeGreaterThan(0);
        expect(offenders).toEqual([]);
    });

    test('扫描器能识别漏参、嵌套调用与函数声明本身', () => {
        const source = [
            'function formatHomePath(target: string, homePath: string) {}',
            'const a = formatHomePath(target, getSystemHomePath());',
            'const b = formatHomePath(target);',
            'const c = formatHomePath(a || "", some(nested, call));'
        ].join('\n');
        const calls = findCalls(source);
        expect(calls).toEqual([
            { args: ['target', 'getSystemHomePath()'], line: 2 },
            { args: ['target'], line: 3 },
            { args: ['a || ""', 'some(nested, call)'], line: 4 }
        ]);
    });

    test('注释里提到的调用不算调用，行号仍与原文一致', () => {
        const source = [
            '// 例如 formatHomePath(path) 这样写是错的',
            'const a = formatHomePath(target, getSystemHomePath());',
            '/*',
            ' * formatHomePath(other)',
            ' */'
        ].join('\n');
        const masked = maskLeadingCommentLines(source);
        expect(masked.split('\n').map((line) => line.length)).toEqual(source.split('\n').map((line) => line.length));
        expect(findCalls(masked)).toEqual([{ args: ['target', 'getSystemHomePath()'], line: 2 }]);
    });
});
