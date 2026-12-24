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

import { performance } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';

/**
 * 在主线程内分片解析 JSON 文本：语义与 JSON.parse 一致，但每消耗一个时间片就
 * `await setImmediate()` 让出事件循环。用于解析大任务文件（实测 30MB 文件
 * JSON.parse 会阻塞主线程 100ms 以上）这类不能冻结界面的场景。
 *
 * 实现要点：
 * - 解析器是同步生成器，只在字符检查点 yield，由异步驱动循环按时间预算决定是否让出，
 *   热路径没有逐值的 Promise 开销（逐值 await 会让大文件解析慢 3 倍）；
 * - 基本类型在容器循环里内联处理，只有容器才走 `yield*` 递归——值数量通常是容器数量
 *   的 6 倍以上，逐值委托生成器的开销很大；
 * - 字符串用 indexOf 跳到下一个引号（原生实现，比逐字符 charCode 循环快 3 倍），
 *   再回溯数引号前的连续反斜杠判断是否被转义；转义内容与数字解码交给原生 JSON.parse。
 */

const DEFAULT_SLICE_MS = 5;
const YIELD_CHECK_INTERVAL = 8192;
// 小文档直接走原生 JSON.parse：256KB 约 0.9ms，远小于一个时间片；分片解析器对
// 这种输入反而慢一个数量级（生成器与逐串解码的固定开销），没必要为它让出事件循环。
const SMALL_DOCUMENT_CHARS = 256 * 1024;
// 字符串里的裸控制字符（0x00-0x1f）在 JSON 中非法
// eslint-disable-next-line no-control-regex
const ANY_CONTROL = /[\u0000-\u001f]/;

export interface ChunkedJsonParseOptions {
    /** 单次同步片段的时间预算（毫秒），超过后让出事件循环；0 表示每个检查点都让出 */
    sliceMs?: number;
}

export async function parseJsonChunkedAsync(text: string, options: ChunkedJsonParseOptions = {}): Promise<unknown> {
    if (text.length <= SMALL_DOCUMENT_CHARS) return JSON.parse(text);
    const sliceMs = options.sliceMs ?? DEFAULT_SLICE_MS;
    const parser = parseJsonGenerator(text);
    let lastYield = performance.now();
    while (true) {
        const step = parser.next();
        if (step.done) return step.value;
        if (performance.now() - lastYield < sliceMs) continue;
        await setImmediate();
        lastYield = performance.now();
    }
}

/** 同步生成器：每消耗 YIELD_CHECK_INTERVAL 个字符 yield 一次，由调用方决定是否让出。 */
function* parseJsonGenerator(text: string): Generator<void, unknown, void> {
    const length = text.length;
    let index = 0;
    let nextCheck = YIELD_CHECK_INTERVAL;
    // 字符串内是否还需要逐串校验裸控制字符。整份文本不含控制字符时（JSON.stringify 的
    // 产物即是如此）无需校验；一次全量测试比逐串测试便宜得多。
    const checkControls = ANY_CONTROL.test(text);
    // 下一个反斜杠的绝对位置。用它判断字符串内是否有转义，避免每个字符串都从头扫到
    // 文件末尾（那会退化成 O(n²)）；只在已越界时向前查找一次。
    let nextBackslash = text.indexOf('\\');
    if (nextBackslash === -1) nextBackslash = length;

    const skipWhitespace = (): void => {
        while (index < length) {
            const code = text.charCodeAt(index);
            if (code === 0x20 || code === 0x0a || code === 0x0d || code === 0x09) index++;
            else break;
        }
    };

    /** 当前位置是起始引号，读完返回解码后的字符串（index 指向结束引号之后）。 */
    const readString = (): string => {
        const start = index;
        let cursor = start + 1;
        while (true) {
            const quote = text.indexOf('"', cursor);
            if (quote === -1) throw new SyntaxError('Unterminated string in JSON');
            // 数引号前连续反斜杠：奇数个表示引号被转义，继续找结束引号
            let backslashes = 0;
            for (let i = quote - 1; i > start && text.charCodeAt(i) === 0x5c; i--) backslashes++;
            if (backslashes % 2 === 1) {
                cursor = quote + 1;
                continue;
            }
            index = quote + 1;
            if (nextBackslash < start) nextBackslash = text.indexOf('\\', start + 1);
            if (nextBackslash === -1) nextBackslash = length;
            // 无转义的字符串原文即解码结果；有转义（\n、\uXXXX、代理对等）时交给原生 JSON.parse
            if (nextBackslash >= quote) {
                const raw = text.slice(start + 1, quote);
                if (checkControls && ANY_CONTROL.test(raw)) {
                    throw new SyntaxError('Bad control character in JSON string');
                }
                return raw;
            }
            return JSON.parse(text.slice(start, quote + 1)) as string;
        }
    };

    /** 当前位置是标量起始（数字/true/false/null）。 */
    const readScalar = (): unknown => {
        const start = index;
        // 整数快路径：<=15 位十进制逐位累加，与 JSON.parse 完全一致（安全整数）；
        // 更长的整数、小数、指数都交回原生解析，避免大整数的浮点舍入差异。
        let cursor = index;
        let negative = false;
        if (text.charCodeAt(cursor) === 0x2d) {
            negative = true;
            cursor++;
        }
        let digits = 0;
        let value = 0;
        while (cursor < length) {
            const code = text.charCodeAt(cursor);
            if (code < 0x30 || code > 0x39) break;
            value = value * 10 + (code - 0x30);
            digits++;
            cursor++;
        }
        const next = text.charCodeAt(cursor);
        const plainInteger =
            digits > 0 &&
            digits <= 15 &&
            !(digits > 1 && text.charCodeAt(start + (negative ? 1 : 0)) === 0x30) &&
            next !== 0x2e && // .
            next !== 0x65 && // e
            next !== 0x45; // E
        if (plainInteger) {
            index = cursor;
            // -0 与 JSON.parse 一致返回 -0
            return negative ? -value : value;
        }
        while (index < length) {
            const code = text.charCodeAt(index);
            if (
                code === 0x2c || // ,
                code === 0x5d || // ]
                code === 0x7d || // }
                code === 0x20 ||
                code === 0x0a ||
                code === 0x0d ||
                code === 0x09
            ) {
                break;
            }
            index++;
        }
        const raw = text.slice(start, index);
        if (raw === 'true') return true;
        if (raw === 'false') return false;
        if (raw === 'null') return null;
        const parsed = JSON.parse(raw) as unknown;
        if (typeof parsed !== 'number') throw new SyntaxError('Unexpected token in JSON');
        return parsed;
    };

    const parseArray = function* (): Generator<void, unknown[], void> {
        index++; // [
        const result: unknown[] = [];
        skipWhitespace();
        if (text.charCodeAt(index) === 0x5d) {
            index++;
            return result;
        }
        while (true) {
            skipWhitespace();
            if (index >= length) throw new SyntaxError('Unexpected end of JSON input');
            if (index >= nextCheck) {
                nextCheck = index + YIELD_CHECK_INTERVAL;
                yield;
            }
            const code = text.charCodeAt(index);
            if (code === 0x7b) {
                result.push(yield* parseObject());
            } else if (code === 0x5b) {
                result.push(yield* parseArray());
            } else if (code === 0x22) {
                result.push(readString());
            } else {
                result.push(readScalar());
            }
            skipWhitespace();
            const next = text.charCodeAt(index);
            if (next === 0x2c) {
                index++;
                continue;
            }
            if (next === 0x5d) {
                index++;
                return result;
            }
            throw new SyntaxError('Expected "," or "]" in JSON array');
        }
    };

    const parseObject = function* (): Generator<void, Record<string, unknown>, void> {
        index++; // {
        const result: Record<string, unknown> = {};
        skipWhitespace();
        if (text.charCodeAt(index) === 0x7d) {
            index++;
            return result;
        }
        while (true) {
            skipWhitespace();
            if (text.charCodeAt(index) !== 0x22) throw new SyntaxError('Expected property name in JSON object');
            const key = readString();
            skipWhitespace();
            if (text.charCodeAt(index) !== 0x3a) throw new SyntaxError('Expected ":" in JSON object');
            index++;
            skipWhitespace();
            if (index >= length) throw new SyntaxError('Unexpected end of JSON input');
            if (index >= nextCheck) {
                nextCheck = index + YIELD_CHECK_INTERVAL;
                yield;
            }
            const code = text.charCodeAt(index);
            let value: unknown;
            if (code === 0x7b) {
                value = yield* parseObject();
            } else if (code === 0x5b) {
                value = yield* parseArray();
            } else if (code === 0x22) {
                value = readString();
            } else {
                value = readScalar();
            }
            if (key === '__proto__') {
                // 与 JSON.parse 一致：__proto__ 作为普通自有属性保留，不修改对象原型
                Object.defineProperty(result, key, { value, writable: true, enumerable: true, configurable: true });
            } else {
                result[key] = value;
            }
            skipWhitespace();
            const next = text.charCodeAt(index);
            if (next === 0x2c) {
                index++;
                continue;
            }
            if (next === 0x7d) {
                index++;
                return result;
            }
            throw new SyntaxError('Expected "," or "}" in JSON object');
        }
    };

    skipWhitespace();
    if (index >= length) throw new SyntaxError('Unexpected end of JSON input');
    const first = text.charCodeAt(index);
    let result: unknown;
    if (first === 0x7b) result = yield* parseObject();
    else if (first === 0x5b) result = yield* parseArray();
    else if (first === 0x22) result = readString();
    else result = readScalar();
    skipWhitespace();
    if (index !== length) throw new SyntaxError('Unexpected content after JSON');
    return result;
}
