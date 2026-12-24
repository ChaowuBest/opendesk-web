import { jest } from '@jest/globals';
import { parseJsonChunkedAsync } from '../../../main/utils/json-chunked-parse.js';

/** 大于 SMALL_DOCUMENT_CHARS(256KB) 的填充，强制走分片解析器而不是原生快路径。 */
const FILLER = 'p'.repeat(300 * 1024);

/** 把样本嵌进大文档里，确保真正由生成器解析（否则样本太小会被原生快路径吞掉）。 */
function wrapInLargeDocument(sample: string): string {
    return `{"probe":${sample},"pad":"${FILLER}"}`;
}

describe('parseJsonChunkedAsync', () => {
    test('matches JSON.parse on the JSON grammar (through the chunked parser)', async () => {
        const samples = [
            '{}',
            '[]',
            'null',
            'true',
            'false',
            '0',
            '-0',
            '1e21',
            '-3.14e-7',
            '123456789012345',
            '12345678901234567890',
            '"plain"',
            '"escaped \\"quote\\" \\\\ \\n \\u4e2d \\ud83d\\ude00"',
            '  { "a" : 1 , "b" : [ true , null , "x" ] }  ',
            '{"nested":{"deep":{"list":[[],{},[1,2,3]]}}}',
            '{"emoji":"😀","quote":"\\"}\\"","backslash":"\\\\"}'
        ];
        for (const sample of samples) {
            const chunked = (await parseJsonChunkedAsync(wrapInLargeDocument(sample), { sliceMs: 0 })) as {
                probe?: unknown;
                pad?: unknown;
            };
            expect(chunked.probe).toEqual(JSON.parse(sample));
            expect(chunked.pad).toBe(FILLER);
        }
    });

    test('keeps __proto__ as an own property without polluting the prototype', async () => {
        const sample = '{"__proto__":{"polluted":true},"after":1}';
        const chunked = (await parseJsonChunkedAsync(wrapInLargeDocument(sample), { sliceMs: 0 })) as {
            probe: Record<string, unknown>;
        };
        const probe = chunked.probe;
        expect(Object.keys(probe)).toEqual(['__proto__', 'after']);
        expect(Object.getPrototypeOf(probe)).toBe(Object.prototype);
        expect(probe.polluted).toBeUndefined();
        expect((probe as { __proto__: unknown }).__proto__).toEqual({ polluted: true });
    });

    test('rejects malformed JSON instead of returning a partial value', async () => {
        const invalid = [
            '',
            '   ',
            '{"a":}',
            '{"a":1,}',
            '[1,]',
            '{"a":1',
            '"unterminated',
            '{"a":1} trailing',
            'undefined',
            '{"a":undefined}',
            '{"a":1 "b":2}',
            '{a:1}'
        ];
        for (const sample of invalid) {
            await expect(parseJsonChunkedAsync(wrapInLargeDocument(sample), { sliceMs: 0 })).rejects.toThrow(
                SyntaxError
            );
        }
    });

    test('rejects a large document with trailing garbage', async () => {
        await expect(parseJsonChunkedAsync(`{"pad":"${FILLER}"} trailing`, { sliceMs: 0 })).rejects.toThrow(
            SyntaxError
        );
    });

    test('yields to the event loop while parsing large documents', async () => {
        const payload = {
            chat_context: {
                messages: Array.from({ length: 400 }, (_, index) => ({
                    role: 'assistant',
                    content: [{ type: 'tool_call', args: { payload: 'x'.repeat(2000) + index } }]
                }))
            }
        };
        const text = JSON.stringify(payload);
        let maxGap = 0;
        let last = performance.now();
        const timer = setInterval(() => {
            const now = performance.now();
            maxGap = Math.max(maxGap, now - last);
            last = now;
        }, 1);
        let parsed: unknown;
        try {
            parsed = await parseJsonChunkedAsync(text, { sliceMs: 5 });
        } finally {
            clearInterval(timer);
        }
        expect(parsed).toEqual(payload);
        // 单次同步片段不允许接近整份文档的解析耗时
        expect(maxGap).toBeLessThan(40);
    });

    test('concurrent parses stay independent (解析器没有共享可变状态)', async () => {
        // 调用方（如灵感/插件清单的 Promise.all）会并发调用解析器，必须互不干扰
        const documents = Array.from({ length: 4 }, (_, index) => ({
            id: index,
            body: 'a'.repeat(300 * 1024),
            nested: { list: [index, index + 1, `tail-${index}`] }
        }));
        const texts = documents.map((doc) => JSON.stringify(doc));

        const parsed = await Promise.all(texts.map((text) => parseJsonChunkedAsync(text, { sliceMs: 0 })));
        parsed.forEach((value, index) => expect(value).toEqual(documents[index]));
    });

    test('parses small documents through the native fast path', async () => {
        const spy = jest.spyOn(JSON, 'parse');
        try {
            await expect(parseJsonChunkedAsync('{"a":1}')).resolves.toEqual({ a: 1 });
            expect(spy).toHaveBeenCalledWith('{"a":1}');
        } finally {
            spy.mockRestore();
        }
    });
});
