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

import iconv from 'iconv-lite';

/**
 * shell 输出流里可能混着两种编码：
 *  - legacy：UTF-8 / GBK（cmd、PowerShell、bash 子进程的输出）；
 *  - utf16le：`wsl.exe` 自己的警告行，无 BOM，以 `w\0s\0l\0:\0` 开头，
 *    而它拉起的 bash 子进程输出仍是 UTF-8。
 *
 * 旧实现整段只判一次编码（「UTF-8 解出替换符就整段回退 GBK」），一条 UTF-16LE 行
 * 会让其后所有合法 UTF-8 中文一起被 GBK 解坏（"编译" → "缂栬瘧"）。
 *
 * **判据只有一条**：UTF-16LE 的 ASCII 字符编码为 `xx 00`，NUL 落在**奇数偏移**
 * （高字节位）；而 legacy 文本不含 NUL。所以「本行出现奇数偏移的 NUL」即 UTF-16LE。
 * 只认奇数偏移可以排除 legacy 流里偶发的孤立 NUL（`cat` 二进制、标记文件）。
 *
 * 已知边界：UTF-16LE 行若整行不含 ASCII（如只有 `中文`、`一`），字节层面与 GBK
 * 完全同构，无法区分，按 legacy 处理。真实来源 wsl.exe 的警告都以 `wsl: ` 开头，
 * 必含 ASCII，不受影响。
 */

/** 单编码解码：先试 UTF-8，出现替换符时回退 GBK（Windows 中文代码页 CP936）。 */
function decodeLegacy(buffer: Buffer, utf8?: string): string {
    const text = utf8 ?? buffer.toString('utf8');
    if (!text.includes('\uFFFD')) return text;
    try {
        return iconv.decode(buffer, 'gbk');
    } catch {
        return text;
    }
}

function decodeUtf16le(buffer: Buffer): string {
    const text = buffer.toString('utf16le');
    // 剥离 BOM
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function decodeSegment(buffer: Buffer, utf16: boolean): string {
    if (buffer.length === 0) return '';
    return utf16 ? decodeUtf16le(buffer) : decodeLegacy(buffer);
}

/**
 * 从 from 起找下一个完整行的结束位置（exclusive）；数据未到齐返回 -1。
 *
 * legacy 行以单个 0A 结尾；UTF-16LE 的换行是 `0A 00`（CRLF 为 `0D 00 0A 00`），
 * 0A 作为低字节必在偶数偏移。单次扫描累积「是否见过奇数偏移的 NUL」即可判定：
 *  - 0A 在奇数偏移 → 不可能是 UTF-16LE 换行，legacy 行尾；
 *  - 0A 在偶数偏移，下一字节为 0 → UTF-16LE 换行；
 *  - 0A 在偶数偏移，下一字节非 0 → 见过奇数偏移 NUL 则是 UTF-16LE 行内
 *    「低字节为 0A」的字符（如「上」U+4E0A → `0A 4E`），否则是 legacy 行尾。
 *
 * @param streaming 数据是否可能还有后续。0A 恰是缓冲区末字节时，UTF-16LE 的高字节
 *   可能还在下一片，流式下返回 -1 等待；整段解码（数据已完整）则直接当行尾。
 */
function nextLineEnd(buffer: Buffer, from: number, streaming: boolean): number {
    let sawHighNul = false;
    for (let i = from; i < buffer.length; i++) {
        const byte = buffer[i];
        if (byte === 0) {
            if ((i - from) % 2 === 1) sawHighNul = true;
            continue;
        }
        if (byte !== 0x0a) continue;
        // 0A 落在奇数偏移：不可能是 UTF-16LE 换行（低字节必在偶数偏移）
        if ((i - from) % 2 === 1) return i + 1;
        // 没有出现过高字节 NUL → 本行不可能是 UTF-16LE，0A 就是 legacy 行尾。
        // 这条必须放在 `0A 00` 判断之前：legacy 文本里紧跟换行的裸 NUL（
        // `文件名\n\0后续`）不能冒充 UTF-16LE 换行，否则整行被按 UTF-16LE 解坏。
        if (!sawHighNul) return i + 1;
        if (i + 1 >= buffer.length) return streaming ? -1 : i + 1;
        if (buffer[i + 1] === 0) return i + 2;
    }
    return -1;
}

/** 判定一段完整行的编码：UTF-16LE 的换行是 `0A 00`，末字节为 0。 */
function isUtf16Line(line: Buffer): boolean {
    return line[line.length - 1] === 0;
}

/** 逐行解码：每条 UTF-16LE 行有 `0A 00` 作为自证，不会污染同批次的 legacy 行。 */
function decodeLines(buffer: Buffer): string {
    let decoded = '';
    let cursor = 0;
    while (cursor < buffer.length) {
        const lineEnd = nextLineEnd(buffer, cursor, false);
        if (lineEnd < 0) break;
        const line = buffer.subarray(cursor, lineEnd);
        decoded += decodeSegment(line, isUtf16Line(line));
        cursor = lineEnd;
    }
    if (cursor < buffer.length) {
        // 末行没有换行可自证，退回嗅探本行是否有奇数偏移 NUL
        const tail = buffer.subarray(cursor);
        decoded += decodeSegment(tail, hasHighNul(tail));
    }
    return decoded;
}

/**
 * 本段是否存在「UTF-16LE ASCII 字符」的结构特征：相邻两字节形如 `xx 00`（xx 非 0）。
 *
 * 不用「奇数位是否为 0」这种依赖偏移奇偶的判据：调用方传入的 buffer 起点未必是
 * 码元边界（整段里混着 legacy 前缀时更是如此），一旦基准错位，奇偶判据整体失效。
 * `xx 00` 相邻结构则与起点无关。
 *
 * 也不能放宽成「奇数位有 0」：全 NUL 的二进制数据（`dd if=/dev/zero`）会被误判成
 * UTF-16LE 并按 2 字节一对解掉一半内容。
 */
function hasHighNul(buffer: Buffer): boolean {
    for (let i = 1; i < buffer.length; i++) {
        if (buffer[i] === 0 && buffer[i - 1] !== 0) return true;
    }
    return false;
}

/**
 * 将 shell 命令输出的 Buffer 解码为字符串。
 *
 * 三级策略，按代价从低到高：
 *  1. 整段 UTF-8 解码既无替换符也无 NUL → 直接返回（终端输出的绝大多数情况）；
 *  2. 整段不含 NUL，或含 NUL 但没有任何 UTF-16LE 特征 → 整段一次按 legacy 解码
 *     （GBK 日志、二进制垃圾走这里）；
 *  3. 否则逐行判定编码——一条 UTF-16LE 行不能污染同批次的 UTF-8 / GBK 行。
 *
 * 非 Windows 平台直接使用 UTF-8。
 */
export function decodeShellOutput(buffer: Buffer): string {
    if (process.platform !== 'win32') {
        return buffer.toString('utf8');
    }
    const utf8 = buffer.toString('utf8');
    if (!utf8.includes('\uFFFD') && !utf8.includes('\u0000')) {
        return utf8;
    }
    // 没有「ASCII 字符的高字节是 0」这种结构，就不是 UTF-16LE：整段保持 legacy
    // 一次性解码。这条同时兜住纯 GBK 日志（走快路径）和二进制垃圾（不逐行乱猜）。
    if (!hasHighNul(buffer)) {
        return decodeLegacy(buffer, utf8);
    }
    return decodeLines(buffer);
}

/**
 * 从 from 起找到第一个可安全开始解码的位置，供日志尾部截断等场景使用。
 *
 * 截断点通常按字节数算出，可能落在行中间：直接解码会把半个字符解成替换符，
 * 或让 UTF-16LE 行高低字节互换。
 *
 * 判定不依赖字节偏移的奇偶：`from` 落在 UTF-16LE 码元的**高字节**位置时，相对
 * 偏移的奇偶会整体错一半，此时任何基于奇偶的判据都会失效。这里只认绝对信号：
 *
 *  - 后面存在 `0A 00` → 那是 UTF-16LE 换行（legacy 文本不含 NUL，不可能出现），
 *    行首就在它之后；
 *  - 不存在 `0A 00` → 没有 UTF-16LE 换行，说明后续是 legacy 段（或数据未到行尾），
 *    退回最近的 UTF-8 字符边界。
 *
 * 这条规则也自动跳过 UTF-16LE 行内的 `0A 4E`（「上」U+4E0A）：它不是 `0A 00`。
 */
export function findDecodableStart(buffer: Buffer, from: number): number {
    if (from <= 0) return 0;
    const nl = buffer.indexOf(0x0a, from);
    if (nl >= 0) {
        // 找到的第一个 0A 若紧跟 NUL，就是 UTF-16LE 换行
        if (nl + 1 < buffer.length && buffer[nl + 1] === 0) return nl + 2;
        // 否则可能是 legacy 换行，也可能是 UTF-16LE 行内的「低字节为 0A」字符。
        // 往后找 `0A 00`：找到说明本段属于 UTF-16LE，停在那个换行之后；
        // 找不到说明是 legacy 段，第一个 0A 就是行尾。
        for (let i = nl + 1; i + 1 < buffer.length; i++) {
            if (buffer[i] === 0x0a && buffer[i + 1] === 0) return i + 2;
        }
        return nl + 1;
    }
    // 整段没有换行（单行超长）：退到最近的 UTF-8 字符边界再解码
    let start = from;
    while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start += 1;
    return start;
}

/**
 * 无换行残片的最大缓存字节数。
 *
 * 解码器按行切分以保证多字节字符完整，但「整段无换行」的输出（进度条 \r 重绘、
 * Write-Host -NoNewline、压成一行的 JSON / base64）会让残片无限增长，而
 * `Buffer.concat([pending, chunk])` 每来一片都复制整个 pending，复杂度 O(n²)。
 * 实测 6MiB→107ms、25MiB→1.7s、50MiB→7.4s，全部发生在主进程 stdout 回调里。
 *
 * 因此残片超过该阈值时按字符边界强制切分解码，把复杂度降回线性。
 */
export const SHELL_OUTPUT_PENDING_MAX_BYTES = 64 * 1024;

/** UTF-8 起始字节 → 该字符长度；非法/续字节返回 1（按单字节处理）。 */
function utf8CharLength(lead: number): number {
    if (lead < 0x80) return 1;
    if ((lead & 0xe0) === 0xc0) return 2;
    if ((lead & 0xf0) === 0xe0) return 3;
    if ((lead & 0xf8) === 0xf0) return 4;
    return 1;
}

/** 找不超过 maxBytes 的 UTF-8 字符边界，返回可安全解码的前缀长度。 */
function utf8SafeCut(buffer: Buffer, maxBytes: number): number {
    const limit = Math.min(buffer.length, maxBytes);
    if (limit <= 0) return 0;
    let index = limit - 1;
    let backSteps = 0;
    // 续字节形如 10xxxxxx，最多回退 3 步即可覆盖 4 字节字符
    while (index > 0 && backSteps < 3 && (buffer[index] & 0xc0) === 0x80) {
        index -= 1;
        backSteps += 1;
    }
    const charEnd = index + utf8CharLength(buffer[index]);
    return charEnd <= limit ? limit : index;
}

/**
 * 在不超过 maxBytes 处找到「解码干净」的切点，返回切点与该前缀的解码文本。
 *
 * UTF-8 无法用结构推断 GBK 边界，切在双字节汉字中间会让前后两段各丢半个字符
 * （历史事故表现为中文乱码）。这里用实际解码结果验证：出现替换符就向前回退
 * 1~3 字节重试，取第一个干净切点。解码结果直接返回，调用方不必再解一次。
 */
function findLegacyCut(buffer: Buffer, maxBytes: number): { cut: number; text: string } {
    const base = utf8SafeCut(buffer, maxBytes);
    if (base <= 0) return { cut: base, text: '' };
    const text = decodeLegacy(buffer.subarray(0, base));
    if (!text.includes('\uFFFD')) return { cut: base, text };
    for (let delta = 1; delta <= 3; delta++) {
        const candidate = base - delta;
        if (candidate <= 0) break;
        const candidateText = decodeLegacy(buffer.subarray(0, candidate));
        if (!candidateText.includes('\uFFFD')) return { cut: candidate, text: candidateText };
    }
    return { cut: base, text };
}

/**
 * 找不超过 maxBytes 的 UTF-16LE 码元边界：2 字节对齐，且不切开代理对。
 *
 * emoji 等 U+10000 以上字符占 4 字节，切在高低代理之间会解出 U+FFFD + 一个私有区
 * 字符，两端都不可逆。切点前的码元落在 [0xD800, 0xDC00) 说明它是高代理，需再退 2。
 */
function utf16SafeCut(buffer: Buffer, maxBytes: number): number {
    let cut = Math.min(buffer.length, maxBytes) & ~1;
    if (cut < 2) return cut;
    const unit = buffer.readUInt16LE(cut - 2);
    if (unit >= 0xd800 && unit < 0xdc00) cut -= 2;
    return cut;
}

/**
 * 跨数据分片的 shell 输出流式解码器。
 *
 * 管道以任意大小分片到达（尤其沙箱经中继转发时），UTF-8 多字节字符可能被切断在
 * chunk 边界。逐 chunk 解码时，被切断的半个字符会解出 U+FFFD 并误触发 GBK 回退，
 * 把完好的 UTF-8 中文变成「锟斤拷」，且错误不可逆。
 *
 * 解法：优先缓冲到完整行再解码。行内字符必然完整，编码也不会被误判；未到行尾的
 * 残片缓存到下一分片，流结束时 flush 吐出。
 */
export function createShellOutputDecoder() {
    let pending: Buffer = Buffer.alloc(0);
    /**
     * 当前残片是否属于 UTF-16LE 行内。
     * 强制切分后 pending 从行中间开始，纯汉字片段没有 NUL 线索，必须沿用上次判定。
     */
    let carryUtf16: boolean | undefined;

    return {
        /** 喂入一分片，返回可安全解码的完整文本（可能为空字符串）。 */
        push(chunk: Buffer): string {
            if (chunk.length === 0) return '';
            const combined = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
            // 找到最后一个完整行：其前（含行尾换行）可立即解码
            let lineEnd = 0;
            for (;;) {
                const end = nextLineEnd(combined, lineEnd, true);
                if (end < 0) break;
                lineEnd = end;
            }
            const consumed = combined.subarray(0, lineEnd);
            pending = combined.subarray(lineEnd);
            let decoded = consumed.length > 0 ? decodeShellOutput(consumed) : '';
            // 整行都消费掉时 pending 是新的行首，编码重新嗅探
            if (lineEnd > 0) carryUtf16 = undefined;
            // 残片超过上限时强制切分，把复制量与缓存降回线性
            while (pending.length >= SHELL_OUTPUT_PENDING_MAX_BYTES) {
                const utf16 = carryUtf16 ?? hasHighNul(pending);
                if (utf16) {
                    const cut = utf16SafeCut(pending, SHELL_OUTPUT_PENDING_MAX_BYTES);
                    if (cut <= 0) break;
                    decoded += decodeUtf16le(pending.subarray(0, cut));
                    pending = pending.subarray(cut);
                } else {
                    // 切点必须与解码文本来自同一次计算：再拿 cut 当上限调一次会得出
                    // 更小的切点，字节被丢弃、后续内容错位。
                    const { cut, text } = findLegacyCut(pending, SHELL_OUTPUT_PENDING_MAX_BYTES);
                    if (cut <= 0) break;
                    decoded += text;
                    pending = pending.subarray(cut);
                }
                // 仍在同一行内，后续残片沿用本次编码
                carryUtf16 = utf16;
            }
            return decoded;
        },
        /** 流结束：把剩余残片（可能是不带换行的最后一行）解码吐出。 */
        flush(): string {
            if (pending.length === 0) return '';
            const out = decodeSegment(pending, carryUtf16 ?? hasHighNul(pending));
            pending = Buffer.alloc(0);
            carryUtf16 = undefined;
            return out;
        },
        /** 当前缓存的无换行残片字节数（诊断/测试用）。 */
        pendingBytes(): number {
            return pending.length;
        }
    };
}
