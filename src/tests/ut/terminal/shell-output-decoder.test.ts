import { describe, expect, jest, test } from '@jest/globals';
import iconv from 'iconv-lite';
import {
    createShellOutputDecoder,
    decodeShellOutput,
    findDecodableStart,
    SHELL_OUTPUT_PENDING_MAX_BYTES
} from '../../../main/utils/shell-output-decoder.js';

const maybeWindows = process.platform === 'win32' ? test : test.skip;

/**
 * 终端输出流式解码器的回归测试。
 *
 * 回归背景：解码器为规避「UTF-8 多字节字符被 chunk 边界切断 → 误判 GBK」，
 * 会把未遇到换行的分片缓存到 pending，而缓存实现是
 * `pending = Buffer.concat([pending, chunk])`。遇到不带换行的长输出
 * （进度条 \r 重绘、Write-Host -NoNewline、压成一行的 JSON / base64）时，
 * 每来一个分片都要复制整个 pending，复杂度 O(n²)：
 *   实测 6MiB→107ms、13MiB→413ms、25MiB→1.7s、50MiB→7.4s，
 * 且全部发生在主进程 stdout 'data' 回调里，直接冻结整个 GUI。
 */
describe('createShellOutputDecoder 无换行输出', () => {
    test('pending 长度有上限：不会随着无换行输出无限增长', () => {
        const decoder = createShellOutputDecoder();
        const chunk = Buffer.alloc(64 * 1024, 0x61);
        for (let i = 0; i < 40; i++) {
            decoder.push(chunk);
            expect(decoder.pendingBytes()).toBeLessThanOrEqual(SHELL_OUTPUT_PENDING_MAX_BYTES);
        }
    });

    test('单个超大无换行分片也不会突破 pending 上限', () => {
        const decoder = createShellOutputDecoder();
        const huge = Buffer.alloc(1024 * 1024, 0x61);
        const out = decoder.push(huge);
        expect(decoder.pendingBytes()).toBeLessThanOrEqual(SHELL_OUTPUT_PENDING_MAX_BYTES);
        expect(out.length + decoder.pendingBytes()).toBe(huge.length);
        expect(decoder.flush().length + out.length).toBe(huge.length);
    });

    test('只带行首换行的超大分片，其残片同样受限', () => {
        const decoder = createShellOutputDecoder();
        const huge = Buffer.alloc(1024 * 1024, 0x61);
        huge[0] = 0x0a;
        decoder.push(huge);
        expect(decoder.pendingBytes()).toBeLessThanOrEqual(SHELL_OUTPUT_PENDING_MAX_BYTES);
    });

    test('无换行长输出的内容完整：不丢字节、不产生替换符', () => {
        const decoder = createShellOutputDecoder();
        const text = 'x'.repeat(300 * 1024);
        const bytes = Buffer.from(text, 'utf8');
        let decoded = '';
        for (let offset = 0; offset < bytes.length; offset += 8192) {
            decoded += decoder.push(bytes.subarray(offset, offset + 8192));
        }
        decoded += decoder.flush();
        expect(decoded).toBe(text);
        expect(decoded).not.toContain('\uFFFD');
    });

    test('超长无换行多字节文本不被切断（中文/emoji 无乱码）', () => {
        const decoder = createShellOutputDecoder();
        const text = '中文😀测试'.repeat(20_000);
        const bytes = Buffer.from(text, 'utf8');
        let decoded = '';
        for (let offset = 0; offset < bytes.length; offset += 4096) {
            decoded += decoder.push(bytes.subarray(offset, offset + 4096));
        }
        decoded += decoder.flush();
        expect(decoded).toBe(text);
        expect(decoded).not.toContain('\uFFFD');
    });
});

describe('createShellOutputDecoder 换行输出', () => {
    test('完整行立即输出，残片留待下一分片', () => {
        const decoder = createShellOutputDecoder();
        expect(decoder.push(Buffer.from('alpha\nbeta\npart'))).toBe('alpha\nbeta\n');
        expect(decoder.flush()).toBe('part');
    });

    test('跨分片的多字节字符不会被误判成 GBK', () => {
        const decoder = createShellOutputDecoder();
        // 「中文」的 UTF-8 是 3 字节 x2，逐字节喂入必然把字符切断
        const bytes = Buffer.from('中文\n', 'utf8');
        let decoded = '';
        for (const byte of bytes) decoded += decoder.push(Buffer.from([byte]));
        decoded += decoder.flush();
        expect(decoded).toBe('中文\n');
        expect(decoded).not.toContain('\uFFFD');
    });
});

describe('createShellOutputDecoder 非 UTF-8 输出', () => {
    maybeWindows('无换行的 GBK 巨量中文输出不被切坏', () => {
        const decoder = createShellOutputDecoder();
        const text = '中文输出测试'.repeat(30_000);
        const bytes = iconv.encode(text, 'gbk');
        let decoded = '';
        for (let offset = 0; offset < bytes.length; offset += 8192) {
            decoded += decoder.push(bytes.subarray(offset, offset + 8192));
        }
        decoded += decoder.flush();
        expect(decoded).toBe(text);
        expect(decoded).not.toContain('\uFFFD');
    });
});

/**
 * wsl.exe 会在输出流里写入自己的警告，用的是 **UTF-16LE 无 BOM**，而它子进程
 * （bash）的输出仍是 UTF-8，两者混在同一个流里。
 *
 * 旧实现只做「整段 UTF-8 解码失败 → 整段回退 GBK」，于是：
 *  1. UTF-16LE 的那一行被 GBK 解成乱码；
 *  2. 同一个分片里后续所有合法 UTF-8 中文也一起被 GBK 解坏（"编译" → "缂栬瘧"）。
 */
describe('decodeShellOutput UTF-16LE 无 BOM 输出', () => {
    // wsl.exe 真机原样输出（od 实测字节）：UTF-16LE，无 BOM，CRLF 结尾
    const wslWarning = 'wsl: 检测到 localhost 代理配置，但未镜像到 WSL。NAT 模式下的 WSL 不支持 localhost 代理。\r\n';

    maybeWindows('UTF-16LE 警告不被误判成 GBK', () => {
        const text = decodeShellOutput(Buffer.from(wslWarning, 'utf16le'));
        expect(text).toContain('检测到 localhost 代理配置，但未镜像到 WSL');
    });

    maybeWindows('交互提示等短 ASCII 行也能还原', () => {
        const text = 'wsl: 如需启动，请运行 wsl.exe --install\r\n';
        expect(decodeShellOutput(Buffer.from(text, 'utf16le'))).toBe(text);
    });

    maybeWindows('UTF-16LE 警告与子进程 UTF-8 输出混合时各行独立解码', () => {
        const bytes = Buffer.concat([
            Buffer.from(wslWarning, 'utf16le'),
            Buffer.from('=== 编译检查 Matmul 消融影像 ===\n', 'utf8'),
            Buffer.from('mm_probe.cpp:25:39: error: redefinition of mm_probe\n', 'utf8'),
            Buffer.from('=== FAIL: Matmul 消融影像 ===\n', 'utf8')
        ]);
        const expected =
            wslWarning +
            '=== 编译检查 Matmul 消融影像 ===\n' +
            'mm_probe.cpp:25:39: error: redefinition of mm_probe\n' +
            '=== FAIL: Matmul 消融影像 ===\n';
        const decoder = createShellOutputDecoder();
        expect(decoder.push(bytes) + decoder.flush()).toBe(expected);
        expect(decodeShellOutput(bytes)).toBe(expected);
    });

    /**
     * legacy 行在前、UTF-16LE 行在后（与上一条相反的顺序）。
     *
     * 回归背景：判定「本行是否 UTF-16LE」时曾经对 `0A xx`（xx≠0）做向后探查找
     * NUL。当 legacy 行的 0A 恰好落在偶数偏移、下一字节又不是 NUL 时，探查会
     * 越过行尾去拾取**下一行**（UTF-16LE 段）的 NUL，把整个 legacy 前缀误判成
     * UTF-16LE，整段输出乱码。覆盖不同长度/奇偶的 legacy 前缀，因为触发条件
     * 正是前列长度的奇偶。
     */
    maybeWindows('legacy 行在前、UTF-16LE 行在后时各行独立解码', () => {
        for (const prefix of ['', '$ x\n', '$ bash run.sh\n', '$ bash bash.exe run.sh\n', 'line\n', 'abc\ndef\n']) {
            const bytes = Buffer.concat([Buffer.from(prefix, 'utf8'), Buffer.from(wslWarning, 'utf16le')]);
            expect(decodeShellOutput(bytes)).toBe(prefix + wslWarning);
            const decoder = createShellOutputDecoder();
            expect(decoder.push(bytes) + decoder.flush()).toBe(prefix + wslWarning);
        }
    });

    /**
     * 紧跟在 UTF-16LE 警告行之后的**完整** legacy 行必须自己判编码：bash 的
     * ASCII 输出若沿用上一行编码会被解成乱码。这是「上一行编码只兜底残行」的反例。
     */
    maybeWindows('UTF-16LE 行之后的 ASCII 行按 legacy 解码，不沿用上一行', () => {
        const mixed = Buffer.concat([Buffer.from('wsl: 警告\r\n', 'utf16le'), Buffer.from('hi\n', 'utf8')]);
        for (const size of [1, 3, 7]) {
            const decoder = createShellOutputDecoder();
            let decoded = '';
            for (let offset = 0; offset < mixed.length; offset += size) {
                decoded += decoder.push(mixed.subarray(offset, offset + size));
            }
            decoded += decoder.flush();
            expect(decoded).toBe('wsl: 警告\r\nhi\n');
        }
    });

    maybeWindows('UTF-16LE 警告跨分片到达也能还原', () => {
        const bytes = Buffer.concat([Buffer.from(wslWarning, 'utf16le'), Buffer.from('hi\n', 'utf8')]);
        const decoder = createShellOutputDecoder();
        let decoded = '';
        // 逐字节喂入：最坏情况下把 UTF-16 行切在任意位置
        for (const byte of bytes) decoded += decoder.push(Buffer.from([byte]));
        decoded += decoder.flush();
        expect(decoded).toBe(wslWarning + 'hi\n');
    });

    maybeWindows('连续多条警告行（含空行）都能还原', () => {
        const text = 'wsl: a\r\n\r\nwsl: b\r\n';
        expect(decodeShellOutput(Buffer.from(text, 'utf16le'))).toBe(text);
    });

    /**
     * 「一」U+4E00 编码为 `00 4E`，NUL 全落在**偶数位**（低字节），奇数位一个都没有。
     * 只看奇数位 NUL 会漏掉它，但同行 ASCII 前缀（`wsl: `）提供了高字节 NUL，
     * 整行仍能正确判成 UTF-16LE——真实 wsl.exe 输出必含该前缀。
     */
    maybeWindows('含「一」等低字节为 0 的码点仍能正确解码', () => {
        const text = 'wsl: 一一一\r\n';
        expect(decodeShellOutput(Buffer.from(text, 'utf16le'))).toBe(text);
    });

    maybeWindows('超长无换行 UTF-16LE 输出在强制切分后不错位', () => {
        const text = 'wsl: 检测到 localhost 代理配置。' + '中文警告文本'.repeat(20_000);
        const bytes = Buffer.from(text, 'utf16le');
        expect(bytes.length).toBeGreaterThan(SHELL_OUTPUT_PENDING_MAX_BYTES * 2);
        const decoder = createShellOutputDecoder();
        let decoded = '';
        for (let offset = 0; offset < bytes.length; offset += 4096) {
            decoded += decoder.push(bytes.subarray(offset, offset + 4096));
        }
        decoded += decoder.flush();
        expect(decoded).toBe(text);
        expect(decoded).not.toContain('\u0000');
        expect(decoded).not.toContain('\uFFFD');
    });

    maybeWindows('奇数分片喂入超长 UTF-16LE 行不错位', () => {
        const text = 'wsl: ' + '中文内容'.repeat(30_000);
        const bytes = Buffer.from(text, 'utf16le');
        for (const size of [7, 8_191, 65_537]) {
            const decoder = createShellOutputDecoder();
            let decoded = '';
            for (let offset = 0; offset < bytes.length; offset += size) {
                decoded += decoder.push(bytes.subarray(offset, offset + size));
            }
            decoded += decoder.flush();
            expect(decoded).toBe(text);
        }
    });

    /**
     * 强制切分时不能切开代理对：emoji 占 4 字节，切在高低代理之间会解出
     * U+FFFD + 一个私有区字符，两端都不可逆。
     */
    maybeWindows('超长无换行 UTF-16LE 输出含 emoji 时强制切分不劈开代理对', () => {
        const text = 'wsl: 😀中文警告'.repeat(10_000);
        const bytes = Buffer.from(text, 'utf16le');
        expect(bytes.length).toBeGreaterThan(SHELL_OUTPUT_PENDING_MAX_BYTES * 2);
        const decoder = createShellOutputDecoder();
        let decoded = '';
        for (let offset = 0; offset < bytes.length; offset += 4096) {
            decoded += decoder.push(bytes.subarray(offset, offset + 4096));
        }
        decoded += decoder.flush();
        expect(decoded).toBe(text);
        expect(decoded).not.toContain('\uFFFD');
    });
});

describe('decodeShellOutput', () => {
    maybeWindows('Windows 下 GBK 字节回退解码', () => {
        // "中文" 的 GBK 编码，UTF-8 解码必然产生替换符
        const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
        expect(decodeShellOutput(gbk)).toBe('中文');
    });

    test('合法 UTF-8 原样解码', () => {
        expect(decodeShellOutput(Buffer.from('中文 abc', 'utf8'))).toBe('中文 abc');
    });

    /**
     * legacy 流里夹孤立 NUL（`cat` 二进制、标记文件）时，那个 NUL 落在偶数偏移，
     * 不是 UTF-16LE 的高字节位，因此整段仍按 legacy 解——后续 ASCII 不会丢。
     */
    test('legacy 流里的孤立 NUL 不影响同一行的后续 ASCII', () => {
        const decoder = createShellOutputDecoder();
        let decoded = '';
        for (const part of [Buffer.from('a\n'), Buffer.from([0x00]), Buffer.from('b\n')]) {
            decoded += decoder.push(part);
        }
        decoded += decoder.flush();
        expect(decoded).toBe('a\n\u0000b\n');
    });

    /**
     * UTF-16LE 行若整行不含 ASCII（纯汉字），在字节层面与 GBK 同构、无法区分。
     * 这是明确的取舍：优先保证真实来源（wsl.exe 警告必含 `wsl: ` 前缀）正确。
     */
    maybeWindows('整行无 ASCII 的 UTF-16LE 按 legacy 处理（已知边界）', () => {
        const text = '中文警告';
        // 不保证还原，只要求不抛异常、不产生悬挂 NUL
        const decoded = decodeShellOutput(Buffer.from(text, 'utf16le'));
        expect(typeof decoded).toBe('string');
    });

    /**
     * legacy 文本里紧跟换行的裸 NUL（`文件名\n\0后续`）不能冒充 UTF-16LE 换行。
     *
     * 回归背景：早期实现无条件把 `0A 00` 当成 UTF-16LE 换行，于是 `文件名列表:\n`
     * 后面正好跟一个 0x00 时，整行被按 UTF-16LE 解成「雦뚻郥鞈ꇨ㪨」。判据必须
     * 要求「本行出现过 `xx 00` 结构」才承认 `0A 00` 是 UTF-16LE 换行。
     */
    test('legacy 行尾紧跟裸 NUL 不会被当成 UTF-16LE 换行', () => {
        const buf = Buffer.concat([
            Buffer.from('文件名列表:\n', 'utf8'),
            Buffer.from([0x00]),
            Buffer.from('后续行\n', 'utf8')
        ]);
        expect(decodeShellOutput(buf)).toBe('文件名列表:\n\u0000后续行\n');
    });

    /**
     * 全 NUL 之类纯二进制数据不能被判成 UTF-16LE 并按 2 字节一对吃掉一半内容。
     * 判据要求 `xx 00`（低字节非 0），全 NUL 不满足。
     */
    test('全 NUL 二进制不会被当成 UTF-16LE', () => {
        const buf = Buffer.alloc(1024, 0x00);
        expect(decodeShellOutput(buf).length).toBe(1024);
    });
});

/**
 * 按行判定编码不能让纯 legacy 输出退化成「逐行解码」。
 *
 * 回归背景：早期的按行实现把 GBK 日志切成十几万行、每行各跑一次 UTF-8 探测，
 * 实测 8.9MB GBK 从 54ms 涨到 199ms。现在整段不含 NUL 时直接一次解码完。
 *
 * 用「解码调用次数」断言而不是耗时：耗时与机器、GC、CI 并行负载都相关，必然误报。
 */
describe('decodeShellOutput legacy 整段解码（性能守护）', () => {
    maybeWindows('纯 GBK 日志不逐行处理：iconv 只被整段调用一次', () => {
        const gbkLog = iconv.encode('编译检查 Matmul 消融影像 全部通过\n'.repeat(5000), 'gbk');
        const spy = jest.spyOn(iconv, 'decode');
        try {
            const text = decodeShellOutput(gbkLog);
            expect(text).toContain('编译检查 Matmul 消融影像 全部通过');
            expect(text).not.toContain('\uFFFD');
            expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
        } finally {
            spy.mockRestore();
        }
    });
});

/**
 * findDecodableStart 供日志尾部截断使用：从任意字节偏移向后找第一个可安全解码
 * 的行首。回归背景是「UTF-16LE 行的换行是 0A 00，按 0A 切会留下悬挂 NUL」。
 */
describe('findDecodableStart', () => {
    test('偏移为 0 时原样返回', () => {
        expect(findDecodableStart(Buffer.from('abc\ndef\n', 'utf8'), 0)).toBe(0);
    });

    test('legacy 文本：偏移落在行中间时前进到下一行行首', () => {
        const buf = Buffer.from('aaaa\nbbbb\ncccc\n', 'utf8');
        expect(findDecodableStart(buf, 2)).toBe(5);
    });

    test('单行超长（找不到换行）时退回最近的 UTF-8 字符边界', () => {
        // 截断点落在三字节汉字中间：起点必须前移到该字符的起始字节
        const buf = Buffer.from('中文警告内容', 'utf8');
        const start = findDecodableStart(buf, 2);
        expect(buf.subarray(start).toString('utf8')).not.toContain('\uFFFD');
    });

    maybeWindows('UTF-16LE：跳过 CRLF 的 0A 后遗留的高字节 NUL', () => {
        const buf = Buffer.from('wsl: 警告\r\nwsl: 第二条\r\n', 'utf16le');
        // 偏移落在第一行内部（CR 之前），应前进到第二行起点而不是停在悬挂 NUL 上
        const start = findDecodableStart(buf, buf.indexOf(0x0a) - 4);
        expect(buf[start]).not.toBe(0);
        expect(buf.subarray(start).toString('utf16le')).toBe('wsl: 第二条\r\n');
    });

    /**
     * UTF-16LE 行会被 `0A 4E`（「上」U+4E0A）这类码元切成多块，中间难免有
     * 「恰好不含 NUL」的片段。判断「这个 0A 是 UTF-16LE 行内字符还是 legacy 行尾」
     * 必须看**从起点累计**是否出现过 NUL，逐片段看会把它误判成 legacy 行尾，
     * 于是从错位处开始解码，整段字节高低互换。
     */
    maybeWindows('「上下」切割出的无 NUL 片段不被误判成 legacy 行尾', () => {
        const filler = Buffer.from('x\n'.repeat(4200), 'utf8');
        const warn = 'wsl: 上下上下的警告文本'.repeat(300) + '\r\n';
        const buf = Buffer.concat([filler, Buffer.from(warn, 'utf16le'), Buffer.from('末尾\n', 'utf8')]);
        const start = findDecodableStart(buf, filler.length + 200);
        // 正确行为：一路跳过整个 UTF-16LE 段，落到末尾的 UTF-8 行首
        expect(start).toBe(buf.length - Buffer.byteLength('末尾\n', 'utf8'));
        expect(buf.subarray(start).toString('utf8')).toBe('末尾\n');
    });

    maybeWindows('前面的行含 NUL 不影响后续纯 legacy 行的行首判定', () => {
        const buf = Buffer.concat([
            Buffer.from('abc\n', 'utf8'),
            Buffer.from([0x00, 0x0a]),
            Buffer.from('plain line one\n', 'utf8')
        ]);
        const start = findDecodableStart(buf, 5);
        expect(buf.subarray(start).toString('utf8')).toBe('plain line one\n');
    });
});
