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

/* ------------------------------------------------------------------
 * 文本重复（退化循环）检测
 *
 * 模型在思考或正文通道里陷入退化循环时，会以极短周期重复同一批模板词
 * （`（执行）（内容）好。`、`Emit. / Now. / Ok.`）。历史上单条 part 曾达到
 * 694KB，单次请求空转 12 分钟。流式检测使用互补指标：
 *
 * - M1（短周期）：最近 2048 字符的 distinct-8gram 比。骨架循环的每个窗口
 *   几乎全是重复片段，该比值会迅速跌到 0.2 以下。
 * - M2（长周期）：跨窗口 shingle 去重率及不依赖采样相位的长副本比对。
 *   整段分析被整体重复时，单个窗口内部并不重复（M1 会漏）。
 * - M3（行级）：同几个短文本行反复出现，排除围栏、括号等短语法行。
 * - M4（逐字循环）：连续复读中等长度的段落，或单个文字长时间连打，
 *   即使整体窗口还包含大量正常文本也能检出。
 *
 * 命中后由钩子截断循环并中断当前请求。
 * ------------------------------------------------------------------ */

/**
 * 判定参数。取值由 OpenDesk 历史任务回放标定：
 * - m1Threshold 0.25：395 个正常长片段的最低 distinct-8gram 为 0.296，
 *   已确认的退化片段落在 0.010~0.140，两者之间留有明显间隔。
 * - m2Threshold 0.6：正常片段 99.9 分位为 0.160，退化片段趋近 1.00。
 */
export const REPETITION_CONSTANTS = {
    /** M1 判定窗口（字符） */
    m1Window: 2048,
    /** M1 触发阈值：窗口内 distinct-8gram 比低于该值视为重复 */
    m1Threshold: 0.25,
    /** M1 连续命中次数，用于滤掉瞬时抖动 */
    m1Streak: 2,
    /** M2 shingle 长度（字符） */
    m2Shingle: 32,
    /** M2 shingle 步长（字符） */
    m2Stride: 8,
    /** M2 滚动窗口包含的 shingle 数量，1500 * 8 ≈ 12K 字符 */
    m2Ring: 1500,
    /** M2 触发阈值：滚动窗口内重复 shingle 占比高于该值视为重复 */
    m2Threshold: 0.6,
    /** M3 判定窗口（字符） */
    m3Window: 3000,
    /** M3 窗口内至少要有这么多非空行才判定，避免短文本噪声 */
    m3MinLines: 40,
    /** M3 行唯一率上限：低于该值说明大量行在重复 */
    m3MaxLineUniq: 0.5,
    /** M3 重复的短文本行占全部非空行的最低比例 */
    m3MinRepeatedShortLineRatio: 0.6,
    /** 短行长度上限（字符） */
    m3ShortLineLength: 12,
    /** M4 需要连续复读五遍，避免把少量正常引用当成循环 */
    m4MinCopies: 5,
    m4MinPeriod: 128,
    m4MaxPeriod: 2048,
    m4MinSameLetterRun: 384,
    /** M1–M3 检测间隔；M4 额外检查半步位置，防止短循环落在采样点之间 */
    checkInterval: 512,
    /** 截断点最多向前回退的字符数 */
    boundaryBacktrack: 4000,
    /** 段落去重时的 shingle 长度（字符） */
    segmentShingle: 24,
    /** 段落内已出现过的 shingle 占比超过该值时，判定该段为循环内容 */
    segmentSimThreshold: 0.7,
    /** shingle 集合上限，避免超长 part 无界增长 */
    maxShingles: 40000
} as const;

export type RepetitionMetric = 'm1' | 'm2' | 'm3' | 'm4';

export interface RepetitionVerdict {
    metric: RepetitionMetric;
    /** 触发时的指标取值；长副本比对记录相似度，M4 记录验证过的重复次数。 */
    value: number;
    /** 退化起点的近似位置；M4 精确指向第一份完整副本之后 */
    onset: number;
    /** M1 核实了段内短周期时，实际复读的起点。 */
    exactStart?: number;
    /** M2 以副本对齐或共同锚点验证的安全截断位置。 */
    verifiedKeep?: number;
}

/**
 * 边框字符与空白在 8-gram 里只是排版噪声：一张 ASCII 框图/对齐表格的每一行都带着
 * 相同的框线与整排名空格，会让窗口的 distinct-8gram 掉到 0.17~0.24（正常内容的
 * 最低值），与退化循环区间的 0.01~0.15 挨在一起。取样时把这类字符折叠掉，
 * 框图内容的比值回到 0.8 以上，而真正的复读（如「飞隼市场, 」连打）仍然是 0.003。
 */
const BOX_DRAWING_MIN = 0x2500;
const BOX_DRAWING_MAX = 0x259f;

function isFillerCode(code: number): boolean {
    return code === 0x20 || code === 0x09 || (code >= BOX_DRAWING_MIN && code <= BOX_DRAWING_MAX);
}

/**
 * 取一个 gram 的去噪键：折叠空白与边框字符。
 * 返回 null 表示这个 gram 全由排版噪声组成，不携带内容，既不计入分母也不计入去重。
 * 带 `\0` 前缀是为了让折叠后的键不会与原始子串混淆。
 */
function gramKey(text: string, start: number): string | null {
    let filled = false;
    for (let i = start; i < start + 8; i++) {
        if (isFillerCode(text.charCodeAt(i))) {
            filled = true;
            break;
        }
    }
    // 绝大多数 gram 不含排版噪声，直接返回子串，省掉逐字符拼接。
    if (!filled) return text.substring(start, start + 8);
    let key = '';
    for (let i = start; i < start + 8; i++) {
        if (isFillerCode(text.charCodeAt(i))) continue;
        key += text[i];
    }
    return key.length === 0 ? null : `\0${key}`;
}

/** 窗口内不重复的 gram 占比。值越低越可能是重复文本。 */
function distinctGramRatio(text: string, start: number, end: number, structuredRows: StructuredRows): number {
    const seen = new Set<string>();
    let distinctRecordGrams = 0;
    let total = 0;
    for (let i = start; i + 8 <= end; i += 3) {
        if (structuredRows.contains(i, i + 8)) {
            distinctRecordGrams++;
            total++;
            continue;
        }
        const key = gramKey(text, i);
        if (key === null) continue;
        total++;
        seen.add(key);
    }
    // 整个窗口都是框线与空白时不具备判定意义，按「不重复」处理，避免误伤空表格。
    if (total === 0) return 1;
    return (seen.size + distinctRecordGrams) / total;
}

function shortLoopStart(text: string, end: number): number | undefined {
    const { m1Window, m4MinPeriod, m2Shingle } = REPETITION_CONSTANTS;
    const proofStart = end - m1Window / 2;
    const proof = text.slice(proofStart, end);
    for (const allowVariants of [false, true]) {
        for (let period = 1; period < m4MinPeriod; period++) {
            if (allowVariants) {
                const limit = Math.floor((proof.length - period) / 16);
                let differences = 0;
                for (let i = period; i < proof.length && differences <= limit; i++) {
                    if (proof[i] !== proof[i - period]) differences++;
                }
                if (differences > limit) continue;
            } else if (proof.slice(period) !== proof.slice(0, -period)) continue;

            let start = proofStart;
            while (start > 0) {
                if (text[start - 1] === text[start + period - 1]) {
                    start--;
                    continue;
                }
                if (!allowVariants) break;
                // 跨过编号等短变体前，须在变体之前重新找到逐字匹配；不能向正常正文扩散。
                let previous = start - m2Shingle - 1;
                const floor = Math.max(0, previous - 3);
                while (
                    previous >= floor &&
                    !text.startsWith(text.slice(previous, previous + m2Shingle), previous + period)
                )
                    previous--;
                if (previous < floor) break;
                start = previous;
            }
            return start;
        }
    }
    return undefined;
}

function extendExactRun(text: string, start: number, period: number, floor = 0): number {
    while (start > floor && text[start - 1] === text[start + period - 1]) start--;
    return start;
}

function shortDivisor(copy: string, maxPeriod: number): number | undefined {
    for (let period = 1; period < maxPeriod; period++) {
        if (copy.length % period === 0 && copy.slice(period) === copy.slice(0, -period)) return period;
    }
    return undefined;
}

/** FNV-1a：把 shingle 映射成 32 位整数，避免在集合里保存原始字符串。 */
export function hashShingle(text: string, start: number, length: number): number {
    let hash = 0x811c9dc5;
    for (let i = start; i < start + length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
}

export function updateFenceMarker(line: string, open: string): string {
    const fence = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?$/.exec(line);
    if (!fence) return open;
    const [, marker, suffix] = fence;
    if (open) return marker.startsWith(open) && !suffix.trim() ? '' : open;
    // 反引号围栏的语言标记中不能含反引号，避免把行首的行内代码认成围栏。
    return marker[0] === '`' && suffix.includes('`') ? '' : marker;
}

/** 跟踪仍在推进的结构化记录。重复记录继续参与检测。 */
class StructuredRows {
    private lineStart: number;
    /**
     * 已经扫描到的文本偏移。同一段文本可能被重复扫描（收尾检查不会推进 feed 的
     * 推进网格，多轮请求会对同一个 part 反复收尾），必须幂等，否则已扫过的换行
     * 会被当成新行、表格状态被清空，后续记录失去保护。
     */
    private cursor: number;
    private previousColumns = 0;
    private tableColumns = 0;
    private fence = '';
    private readonly keys = new Set<string>();
    private readonly rows = new Set<number>();
    private ranges: { start: number; end: number }[] = [];
    private recordKind: 'json' | 'list' | 'stack' | undefined;
    private readonly jsonIds = new Set<string | number>();
    private recordNumber = -1;
    private advancingStack = false;

    constructor(start = 0) {
        this.lineStart = start;
        this.cursor = start;
    }

    scan(text: string, start: number, end: number): void {
        if (end <= this.cursor) return;
        const scanStart = Math.max(start, this.cursor);
        const chunk = text.slice(scanStart, end);
        const expiredBefore = end - REPETITION_CONSTANTS.m1Window;
        if (this.ranges.length && this.ranges[0].end <= expiredBefore) {
            this.ranges = this.ranges.filter((range) => range.end > expiredBefore);
        }
        for (let newline = chunk.indexOf('\n'); newline >= 0; newline = chunk.indexOf('\n', newline + 1)) {
            const lineEnd = scanStart + newline;
            const inspectedEnd = Math.min(lineEnd, this.lineStart + REPETITION_CONSTANTS.checkInterval);
            const line = text.slice(this.lineStart, inspectedEnd);
            const complete = inspectedEnd === lineEnd;
            if (
                !complete &&
                this.tableColumns &&
                !line.includes('|') &&
                !/^(?: {4}|\t| {0,3}(?:`{3,}|~{3,}))/.test(line)
            ) {
                // 没有前导竖线的表格，长首列之后才可能出现分隔符。
                const separator = text.indexOf('|', inspectedEnd);
                if (separator >= 0 && separator < lineEnd) {
                    this.lineStart = lineEnd + 1;
                    continue;
                }
            }
            this.scanLine(line, lineEnd, complete);
            this.lineStart = lineEnd + 1;
        }
        this.cursor = end;
    }

    contains(start: number, end: number): boolean {
        return this.ranges.length > 0 && this.ranges.some((range) => range.start <= start && end <= range.end);
    }

    /** 该区间是否大部分已被识别为结构化记录（表格行、JSON 行等）。 */
    coversMostOf(start: number, end: number): boolean {
        let covered = 0;
        for (const range of this.ranges) {
            covered += Math.max(0, Math.min(end, range.end) - Math.max(start, range.start));
        }
        return covered > (end - start) / 2;
    }

    private protectLine(lineEnd: number): void {
        const range = this.ranges.at(-1);
        if (range && range.end >= this.lineStart) range.end = lineEnd + 1;
        else this.ranges.push({ start: this.lineStart, end: lineEnd + 1 });
    }

    private scanRecord(line: string, lineEnd: number): void {
        const row = line.trim();
        if (row.startsWith('{') && /},?$/.test(row)) {
            if (this.recordKind !== 'json') this.jsonIds.clear();
            this.recordKind = 'json';
            try {
                const { id } = JSON.parse(row.replace(/,$/, ''));
                if (
                    (typeof id === 'number' || (typeof id === 'string' && id.length > 0)) &&
                    !this.jsonIds.has(id) &&
                    this.jsonIds.size < REPETITION_CONSTANTS.maxShingles
                ) {
                    this.jsonIds.add(id);
                    this.protectLine(lineEnd);
                }
            } catch {
                // 只保护已解析且有唯一标识的完整 JSON 记录。
            }
            return;
        }

        if (this.recordKind === 'stack' && /^\s+at\s+.*:\d+:\d+\)?\s*$/.test(line)) {
            if (this.advancingStack) this.protectLine(lineEnd);
            return;
        }
        const stack = /^(?:request|req)\s+#?(\d+)\b.*\b(?:error|failed)\b/i.exec(row);
        const record = stack ?? (this.fence ? null : /^ {0,3}(\d{1,9})[.)]\s+\S/.exec(line));
        if (!record) {
            // 有空行的 Markdown 列表仍属于同一组编号。
            if (row || this.recordKind !== 'list') this.recordKind = undefined;
            return;
        }
        const kind = stack ? 'stack' : 'list';
        const number = Number(record[1]);
        if (this.recordKind !== kind) this.recordNumber = -1;
        this.recordKind = kind;
        const advances = number > this.recordNumber;
        if (kind === 'stack') this.advancingStack = advances;
        if (advances) {
            this.protectLine(lineEnd);
            this.recordNumber = number;
        }
    }

    private scanLine(line: string, lineEnd: number, complete: boolean): void {
        const wasInsideFence = Boolean(this.fence);
        this.fence = updateFenceMarker(line, this.fence);
        if (complete) this.scanRecord(line, lineEnd);

        const row = line.trim();
        const cells =
            !this.fence && !wasInsideFence && !/^(?: {4}|\t)/.test(line) && row.includes('|')
                ? row
                      .replace(/^\||(?<!\\)\|$/g, '')
                      .split(/(?<!\\)\|/)
                      .map((cell) => cell.trim())
                : [];
        const isSeparator = complete && cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell));
        if (!isSeparator && this.tableColumns && cells.length) {
            // 长行仍属于该表格，但其内容照常检测；GFM 的缺省单元格按空值处理。
            if (!complete) return;
            const identifyingCells = [cells[0], cells[1] ?? '', cells[this.tableColumns - 1] ?? ''];
            const key = JSON.stringify(identifyingCells);
            const hash = hashShingle(row, 0, row.length);
            if (this.rows.size < REPETITION_CONSTANTS.maxShingles) {
                if (identifyingCells.some(Boolean) && !this.keys.has(key) && !this.rows.has(hash)) {
                    this.protectLine(lineEnd);
                }
                this.keys.add(key);
                this.rows.add(hash);
            }
        } else {
            this.tableColumns = isSeparator && cells.length === this.previousColumns ? cells.length : 0;
            this.keys.clear();
        }
        this.previousColumns = isSeparator || !complete ? 0 : cells.length;
    }
}

/**
 * 增量重复检测器。
 *
 * 调用方每次把 part 的**完整文本**交给 {@link feed}，检测器只处理相较上次
 * 新增的区间，只在固定大小的历史窗口内查找长周期的候选副本。
 */
export class RepetitionDetector {
    private scanned = 0;
    /** M2 的采样游标：与 scanned 分离，flush 补检查后的尾部区间不会被重复采样。 */
    private m2Scanned = 0;
    private structuredRows = new StructuredRows();
    private letterScanned = 0;
    private letterRunStart = 0;
    private readonly shingles = new Set<number>();
    private readonly ring = new Uint8Array(REPETITION_CONSTANTS.m2Ring);
    private ringPos = 0;
    private ringFilled = 0;
    private duplicateShingles = 0;
    private m1Streak = 0;
    /** flush 期间为 true：只有收尾检查才做「两份逐字副本」这种窗口级比对。 */
    private finalizing = false;

    /** 清空状态；带上 startAt 时表示从该位置之后开始新的检测周期。 */
    reset(startAt = 0): void {
        this.scanned = startAt;
        this.m2Scanned = startAt;
        this.structuredRows = new StructuredRows(startAt);
        this.letterScanned = startAt;
        this.letterRunStart = startAt;
        this.shingles.clear();
        this.ring.fill(0);
        this.ringPos = 0;
        this.ringFilled = 0;
        this.duplicateShingles = 0;
        this.m1Streak = 0;
    }

    feed(fullText: string): RepetitionVerdict | null {
        // 文本变短说明请求回滚或 part 被重建，旧状态作废
        if (fullText.length < this.letterScanned) this.reset();

        // 按 checkInterval 逐段推进：一次喂入长文本与多次喂入短增量得到相同判定，
        // 流式与非流式（测试、回放）走同一条路径。
        const { checkInterval } = REPETITION_CONSTANTS;
        let verdict: RepetitionVerdict | null = null;
        while (fullText.length - this.scanned >= checkInterval) {
            const end = this.scanned + checkInterval;
            this.structuredRows.scan(fullText, this.scanned, end);
            verdict =
                this.scanLetterRun(fullText, end) ??
                this.checkM4(fullText, end - checkInterval / 2) ??
                this.checkM1(fullText, end) ??
                this.checkM2(fullText, end) ??
                this.checkM3(fullText, end) ??
                this.checkM4(fullText, end);
            this.scanned = end;
            if (verdict) {
                // 命中后从当前位置重新开始，避免同一段退化被反复判定
                this.reset(end);
                break;
            }
        }
        if (verdict) return verdict;
        // 连打可以在一个采样区间内达到阈值并结束，也可以恰好落在流的最后一个分片。
        const tailVerdict = this.scanLetterRun(fullText, fullText.length);
        if (tailVerdict) this.reset(this.letterScanned);
        return tailVerdict;
    }

    /**
     * 流结束时对末尾不足一个 checkInterval 的区间补一次完整判定。
     *
     * {@link feed} 只在整段推进到 checkInterval 边界时检查，最后不足 512 字符的尾巴
     * 一直没人判定：一段 10000 字符、5 份逐字相同的复读，只要流恰好停在这里就整段漏检。
     * 这里按当前文本长度做一次不改变推进网格的检查，未命中时保留 M1 的连续计数语义。
     */
    flush(fullText: string): RepetitionVerdict | null {
        if (fullText.length < this.letterScanned) this.reset();
        const end = fullText.length;
        if (end <= this.scanned) return null;
        this.structuredRows.scan(fullText, this.scanned, end);
        const streak = this.m1Streak;
        let verdict: RepetitionVerdict | null;
        this.finalizing = true;
        try {
            verdict =
                this.scanLetterRun(fullText, end) ??
                this.checkM1(fullText, end) ??
                this.checkM2(fullText, end) ??
                this.checkM3(fullText, end) ??
                this.checkM4(fullText, end);
        } finally {
            this.finalizing = false;
        }
        if (!verdict) {
            // 尾部区间不在 512 网格上，不参与「连续窗口」计数，否则会与后续检查重复累加。
            this.m1Streak = streak;
            return null;
        }
        this.reset(end);
        return verdict;
    }

    private scanLetterRun(text: string, end: number): RepetitionVerdict | null {
        let letter = text.charCodeAt(this.letterRunStart);
        while (this.letterScanned < end) {
            const position = this.letterScanned++;
            const code = text.charCodeAt(position);
            if (code !== letter) {
                this.letterRunStart = position;
                letter = code;
            }
            const length = this.letterScanned - this.letterRunStart;
            if (length === REPETITION_CONSTANTS.m4MinSameLetterRun && /\p{L}/u.test(text[position])) {
                return { metric: 'm4', value: length, onset: this.letterRunStart + 1 };
            }
        }
        return null;
    }

    private checkM1(fullText: string, end: number): RepetitionVerdict | null {
        const { m1Window, m1Threshold, m1Streak } = REPETITION_CONSTANTS;
        if (end < m1Window) return null;

        const ratio = distinctGramRatio(fullText, end - m1Window, end, this.structuredRows);
        this.m1Streak = ratio < m1Threshold ? this.m1Streak + 1 : 0;
        if (this.m1Streak < m1Streak) return null;

        const exactStart = shortLoopStart(fullText, end);
        return {
            metric: 'm1',
            value: ratio,
            onset: end - m1Window,
            ...(exactStart === undefined ? {} : { exactStart })
        };
    }

    private checkM2(fullText: string, end: number): RepetitionVerdict | null {
        const { m2Shingle, m2Stride, m2Ring, m2Threshold, maxShingles } = REPETITION_CONSTANTS;

        for (let i = this.m2Scanned; i + m2Shingle <= end; i += m2Stride) {
            const hash = hashShingle(fullText, i, m2Shingle);
            const duplicate = this.shingles.has(hash) ? 1 : 0;
            if (!duplicate) {
                this.shingles.add(hash);
                if (this.shingles.size > maxShingles) this.evictOldestShingles();
            }
            const sample = duplicate && !this.structuredRows.contains(i, i + m2Shingle) ? 1 : 0;
            this.duplicateShingles += sample - this.ring[this.ringPos];
            this.ring[this.ringPos] = sample;
            this.ringPos = (this.ringPos + 1) % m2Ring;
            if (this.ringFilled < m2Ring) this.ringFilled++;
        }
        this.m2Scanned = end;

        const ratio = this.ringFilled === m2Ring ? this.duplicateShingles / m2Ring : 0;
        const evidence = this.ringFilled === m2Ring && ratio > m2Threshold && repeatedTailEvidence(fullText, end);
        const sampledKeep = evidence
            ? (findTailCopyEnd(fullText, end, end, REPETITION_CONSTANTS.m4MinPeriod) ?? evidence.keep)
            : undefined;
        // 注意：不能只用环形窗口的重复率作为「是否值得逐字比对」的门槛。复读周期不是
        // 采样步长（8）的整数倍时，第二份副本的采样点整体错位，重复率恒为 0，只有
        // 不依赖采样相位的副本对齐能找到它。
        const alignedCopy =
            sampledKeep === undefined && !this.structuredRows.coversMostOf(end - REPETITION_CONSTANTS.m1Window, end)
                ? findLongAlignedCopy(fullText, end, this.structuredRows)
                : undefined;
        // 两份逐字相同的超长副本：整段分析被原样复述一遍，三份证据永远不会出现。
        // 只在收尾（flush）时判定：第二份还没输出完时无法逐字比对，流式中检查它既
        // 没有意义、又会在每个检查点付出一次窗口级扫描。
        const exactTwoCopy =
            this.finalizing && sampledKeep === undefined && alignedCopy === undefined
                ? findExactTailCopy(fullText, end)
                : undefined;
        const verifiedKeep = sampledKeep ?? alignedCopy?.keep ?? exactTwoCopy;
        if (verifiedKeep === undefined) return null;
        return {
            metric: 'm2',
            value: alignedCopy?.similarity ?? ratio,
            onset: Math.max(0, end - m2Ring * m2Stride),
            verifiedKeep
        };
    }

    /**
     * M3：行级重复。
     *
     * 退化循环真正的特征不是「字符重复」，而是「同几个极短行反复出现」——
     * 循环里常夹着措辞微调的变体长句，会把字符级多样性（M1）抬高到阈值之上，
     * 但行级几乎全是重复的短模板词。要求短行占比足够高，是为了把「正常重复
     * 日志」（如连续打印的堆栈，行较长且形态稳定）排除在外。
     */
    private checkM3(fullText: string, end: number): RepetitionVerdict | null {
        const { m3Window, m3MinLines, m3MaxLineUniq, m3MinRepeatedShortLineRatio, m3ShortLineLength } =
            REPETITION_CONSTANTS;
        // 窗口允许在文本中段被「截短」：短片段（总长刚过一个窗口）也要有判定机会，
        // 否则 3000 字符左右的退化片段会整段漏检。
        if (end < m3Window / 2) return null;

        const start = Math.max(0, end - m3Window);
        const rawLines = fullText.slice(start, end).split('\n');
        const lines = rawLines.map((line) => line.trim()).filter(Boolean);
        if (lines.length < m3MinLines) return null;

        const uniq = new Set(lines).size / lines.length;
        if (uniq >= m3MaxLineUniq) return null;

        const shortLines = new Map<string, number>();
        for (const line of lines) {
            if (line.length <= m3ShortLineLength && /\p{L}/u.test(line) && !/[`{}[\]=<>;\\]/.test(line)) {
                shortLines.set(line, (shortLines.get(line) ?? 0) + 1);
            }
        }
        let repeatedShortLines = 0;
        for (const count of shortLines.values()) {
            if (count > 1) repeatedShortLines += count;
        }
        if (repeatedShortLines / lines.length < m3MinRepeatedShortLineRatio) return null;

        // 窗口起点可能仍是正常内容，只从首个反复出现的骨架行开始截断。
        let onset = start;
        for (const line of rawLines) {
            if ((shortLines.get(line.trim()) ?? 0) > 1) break;
            onset += line.length + 1;
        }
        return { metric: 'm3', value: uniq, onset };
    }

    private checkM4(text: string, end: number): RepetitionVerdict | null {
        const { m2Shingle: anchorLength, m4MinCopies, m4MinPeriod, m4MaxPeriod } = REPETITION_CONSTANTS;
        if (end < m4MinPeriod * m4MinCopies) return null;

        // 同一个锚点可能在副本内部出现多次，不能把最近一次匹配当成唯一候选。
        const window = text.slice(Math.max(0, end - m4MaxPeriod - anchorLength), end);
        const anchorStart = window.length - anchorLength;
        const anchor = window.slice(anchorStart);
        const nearest = window.lastIndexOf(anchor, anchorStart - 1);
        if (nearest < 0) return null;
        let before = Math.min(nearest, anchorStart - m4MinPeriod);
        while (before >= 0) {
            const previous = window.lastIndexOf(anchor, before);
            if (previous < 0) break;
            const period = anchorStart - previous;
            const start = end - period * m4MinCopies;
            if (start < 0) break;
            before = previous - 1;
            if (text.slice(start, end - period) !== text.slice(start + period, end)) continue;

            // 短标点或填充行的成倍周期不属于 M4。跳过完全落在这段短周期内的候选。
            const divisor =
                anchorStart - nearest < m4MinPeriod
                    ? shortDivisor(text.slice(end - period, end), m4MinPeriod)
                    : undefined;
            if (divisor !== undefined) {
                const runStart = extendExactRun(text, start, divisor, Math.max(0, end - m4MaxPeriod * m4MinCopies));
                before = Math.min(before, anchorStart - Math.floor((end - runStart) / m4MinCopies) - 1);
                continue;
            }
            const runStart = extendExactRun(text, start, period);
            return { metric: 'm4', value: Math.floor((end - runStart) / period), onset: runStart + period };
        }
        return null;
    }

    private evictOldestShingles(): void {
        const dropCount = Math.floor(REPETITION_CONSTANTS.maxShingles / 2);
        let dropped = 0;
        for (const hash of this.shingles) {
            this.shingles.delete(hash);
            if (++dropped >= dropCount) break;
        }
    }
}

const COPY_EDIT_BUDGET = 32;
const COPY_SUBSTITUTION_BUDGET = 8;

/** 两份快照可能是用户要求的对照，M2 要在多个尾部位置看到第三份证据。 */
function repeatedTailEvidence(text: string, end: number): { keep?: number } | undefined {
    const { maxShingles, m2Stride, m2Shingle, checkInterval, m4MinPeriod } = REPETITION_CONSTANTS;
    const base = Math.max(0, end - maxShingles * m2Stride);
    const recent = text.slice(base, end);
    const anchors = new Set<string>();
    let bestCopies = 2;
    let keep: number | undefined;
    for (let i = 0; i < 8; i++) {
        const right = recent.length - i * checkInterval;
        const anchor = recent.slice(right - 2 * m2Shingle, right);
        if (anchors.has(anchor)) continue;
        const previous = recent.lastIndexOf(anchor, right - 4 * m2Shingle);
        if (previous < 2 * m2Shingle || recent.lastIndexOf(anchor, previous - 2 * m2Shingle) < 0) continue;
        anchors.add(anchor);
        const last = right - anchor.length;
        if (last - previous < m4MinPeriod) continue;

        // 逐字对齐不能确认边界时，保留到第二份副本的锚点，避免用估算窗口截掉正常前缀。
        let next = previous;
        let first = previousCopyAnchor(recent, anchor, next, last - next);
        if (first < 0) continue;
        let copies = 3;
        for (;;) {
            const earlier = previousCopyAnchor(recent, anchor, first, next - first);
            if (earlier < 0) break;
            next = first;
            first = earlier;
            copies++;
        }
        if (copies > bestCopies || (copies === bestCopies && base + next > (keep ?? -1))) {
            bestCopies = copies;
            keep = base + next;
        }
    }
    return anchors.size >= 4 ? { keep } : undefined;
}

/** 锚点之间可能仍有相同内容。以实际编辑距离扣预算，避免把紧邻变体之间的正文算成替换。 */
function countCopyEdits(left: string, right: string): { edits: number; substitutions: number } {
    const editWeight = COPY_EDIT_BUDGET + 1;
    const row = Uint16Array.from({ length: right.length + 1 }, (_, i) => i * editWeight);
    for (let i = 0; i < left.length; i++) {
        let diagonal = row[0];
        row[0] += editWeight;
        for (let j = 0; j < right.length; j++) {
            const above = row[j + 1];
            row[j + 1] = Math.min(
                row[j] + editWeight,
                above + editWeight,
                diagonal + (left[i] === right[j] ? 0 : editWeight + 1)
            );
            diagonal = above;
        }
    }
    const score = row[right.length];
    return { edits: Math.floor(score / editWeight), substitutions: score % editWeight };
}

/** 在有限范围内查找所有副本共有的逐字锚点，优先选择移动最小的一组位置。 */
function findCopyAlignment(
    text: string,
    cursors: readonly number[],
    bounds: readonly number[],
    budget: number,
    backwards = false
): number[] | undefined {
    const size = REPETITION_CONSTANTS.m2Shingle;
    // 搜索范围包含锚点之间保持不变的正文，编辑预算只由后续距离校验扣减。
    const maxOffset = budget ? budget + size : 0;
    const windows = cursors.map((cursor, i) =>
        backwards
            ? text
                  .slice(Math.max(bounds[i], cursor - size - maxOffset), cursor)
                  .split('')
                  .reverse()
                  .join('')
            : text.slice(cursor, Math.min(bounds[i], cursor + size + maxOffset))
    );
    let best: number[] | undefined;
    let bestDistance = maxOffset + 1;
    for (let offset = 0; offset < bestDistance && offset + size <= windows[0].length; offset++) {
        const anchor = windows[0].slice(offset, offset + size);
        const offsets = [offset, ...windows.slice(1).map((window) => window.indexOf(anchor))];
        if (offsets.includes(-1)) continue;
        const distance = Math.max(...offsets);
        if (distance < bestDistance) {
            best = offsets;
            bestDistance = distance;
        }
    }
    return best;
}

function isNearCopy(text: string, start: number, middle: number, end: number): boolean {
    let budget = COPY_EDIT_BUDGET;
    let substitutions = COPY_SUBSTITUTION_BUDGET;
    let left = start;
    let right = middle;
    while (left < middle && right < end) {
        if (text.charCodeAt(left) !== text.charCodeAt(right)) {
            const offsets = findCopyAlignment(text, [left, right], [middle, end], budget);
            if (offsets) {
                const edits = countCopyEdits(
                    text.slice(left, left + offsets[0]),
                    text.slice(right, right + offsets[1])
                );
                budget -= edits.edits;
                substitutions -= edits.substitutions;
                if (budget < 0 || substitutions < 0) return false;
                left += offsets[0] + REPETITION_CONSTANTS.m2Shingle;
                right += offsets[1] + REPETITION_CONSTANTS.m2Shingle;
                continue;
            }
            if (--budget < 0 || --substitutions < 0) return false;
        }
        left++;
        right++;
    }
    return middle - left + end - right <= budget;
}

function previousCopyAnchor(text: string, anchor: string, right: number, period: number): number {
    const projected = right - period;
    const lower = Math.max(0, projected - anchor.length);
    const upper = Math.min(right - anchor.length, projected + anchor.length);
    if (upper < lower) return -1;
    const match = text.slice(lower, upper + anchor.length).lastIndexOf(anchor);
    return match < 0 ? -1 : lower + match;
}

/** 验证三个等长副本。逐字符允许少量替换，避免候选锚点碰巧重复就中断。 */
function findLongAlignedCopy(
    text: string,
    end: number,
    rows: StructuredRows
): { keep: number; similarity: number } | undefined {
    const { maxShingles, m2Stride, m2Shingle, m4MaxPeriod } = REPETITION_CONSTANTS;
    const minPeriod = m4MaxPeriod + 1;
    const maxPeriod = Math.min(Math.floor(end / 3), maxShingles * m2Stride);
    if (maxPeriod < minPeriod) return undefined;

    // 用多个尾部锚点避开少量替换。搜索前一份副本时不限制位置的采样相位。
    const searchStart = Math.max(0, end - maxPeriod - m2Shingle - 128);
    const search = text.slice(searchStart, end);
    let rejectedPeriods: Set<number> | undefined;
    for (const offset of [0, 16, 48, 80, 128]) {
        const anchorAt = end - offset - m2Shingle;
        if (rows.contains(anchorAt, anchorAt + m2Shingle)) continue;
        const anchor = text.slice(anchorAt, anchorAt + m2Shingle);
        let before = anchorAt - searchStart - minPeriod;
        const firstMatch = search.indexOf(anchor, Math.max(0, anchorAt - searchStart - maxPeriod));
        // 正常文本通常只有锚点自身。用正向搜索排除这类窗口，再按原顺序验证最近的候选。
        if (firstMatch < 0) continue;
        for (let attempt = 0; attempt < 3 && before >= firstMatch; attempt++) {
            const previous = search.lastIndexOf(anchor, before);
            before = previous - 1;
            const period = anchorAt - searchStart - previous;
            if (rejectedPeriods?.has(period)) continue;
            const start = end - 3 * period;
            const differences = countLongCopyDifferences(text, start, period);
            if (differences === undefined) {
                // 不同锚点可能指向同一个周期，此处验证的三个区间完全相同。
                (rejectedPeriods ??= new Set()).add(period);
                continue;
            }

            let first = start;
            while (first > 0) {
                const pos = first - 1;
                if (text[pos] !== text[pos + period] || text[pos] !== text[pos + 2 * period]) {
                    // 只跨过两侧仍有共同正文的孤立替换，避免回溯进无关前缀。
                    const shared = text.slice(pos - 16, pos);
                    if (
                        pos < 16 ||
                        !text.startsWith(shared, pos + period - 16) ||
                        !text.startsWith(shared, pos + 2 * period - 16)
                    )
                        break;
                }
                first--;
            }
            return { keep: first + period, similarity: 1 - differences / period };
        }
    }
    return undefined;
}

/**
 * 行级佐证：两份逐字相同的长副本内每一行都必然出现两次。
 * 门槛只要「有换行的多行文本」：单行的 hex / base64 转储（没有换行）拿不到行级证据，
 * 不会被两份副本规则打断；长段落（每行几百字符）也能被覆盖，不能用 M3 的 40 行门槛。
 */
function hasRepeatedLines(text: string, start: number, end: number): boolean {
    const lines = text
        .slice(start, end)
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    if (lines.length < 2) return false;
    const counts = new Map<string, number>();
    for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
    let repeated = 0;
    for (const count of counts.values()) if (count > 1) repeated += count;
    return repeated / lines.length > 0.3;
}

/**
 * 两份逐字相同的超长副本。
 *
 * 退化循环最常见的形态之一是「整段分析被原文复述一遍」：单窗口指标看不到重复，
 * 三份副本证据也永远凑不齐（只有两份）。这里要求两份都超过 8K、逐字相同，并且
 * 行级也明显重复，才认定第一份之后的整段是复读——用户主动要求对照的两份快照之间
 * 总有分隔标题或措辞差异，逐字相同只可能是模型空转。
 *
 * @returns 第二份副本的起点（保留第一份）
 */
function findExactTailCopy(text: string, end: number): number | undefined {
    const { m2Shingle, m4MaxPeriod } = REPETITION_CONSTANTS;
    const minPeriod = Math.max(m4MaxPeriod + 1, 8192);
    if (end < 2 * minPeriod) return undefined;
    for (const offset of [0, 16, 48, 80, 128]) {
        const anchorAt = end - offset - m2Shingle;
        if (anchorAt < minPeriod) continue;
        const anchor = text.slice(anchorAt, anchorAt + m2Shingle);
        let before = anchorAt - minPeriod;
        for (let attempt = 0; attempt < 3 && before >= 0; attempt++) {
            const previous = text.lastIndexOf(anchor, before);
            if (previous < 0) break;
            before = previous - 1;
            const period = anchorAt - previous;
            if (period < minPeriod || end < 2 * period) continue;
            if (text.slice(end - period, end) !== text.slice(end - 2 * period, end - period)) continue;
            if (!hasRepeatedLines(text, end - 2 * period, end)) continue;
            return end - period;
        }
    }
    return undefined;
}

function countLongCopyDifferences(text: string, start: number, period: number): number | undefined {
    const limit = Math.floor(period / 40);
    let differences = 0;
    for (let i = start; i < start + period; i++) {
        if (text[i] === text[i + period] && text[i] === text[i + 2 * period]) continue;
        if (++differences > limit) return undefined;
    }
    return differences;
}

function firstCopyEnd(text: string, start: number, next: number, following: number): number {
    const cursors = [start, next, following];
    const bounds = [Math.max(0, start - (next - start) - COPY_EDIT_BUDGET), start, next];
    let budget = COPY_EDIT_BUDGET;
    let substitutions = COPY_SUBSTITUTION_BUDGET;
    while (cursors.every((cursor, i) => cursor > bounds[i])) {
        const char = text.charCodeAt(cursors[0] - 1);
        if (cursors.every((cursor) => text.charCodeAt(cursor - 1) === char)) {
            for (let i = 0; i < cursors.length; i++) cursors[i]--;
            continue;
        }
        // 回溯变体时，较早位置必须有三份副本的共同锚点，避免跨进不属于循环的前缀。
        const offsets = findCopyAlignment(text, cursors, bounds, budget, true);
        if (!offsets) break;
        // 独立段落后也可能恰好与副本尾部相似，不能把段落边界当成插入内容跳过。
        const gaps = offsets.map((offset, i) => text.slice(cursors[i] - offset, cursors[i]));
        if (gaps.some((gap) => /\r?\n[ \t]*\r?\n/.test(gap))) break;
        const leftEdits = countCopyEdits(gaps[0], gaps[1]);
        const rightEdits = countCopyEdits(gaps[1], gaps[2]);
        budget -= Math.max(leftEdits.edits, rightEdits.edits);
        substitutions -= Math.max(leftEdits.substitutions, rightEdits.substitutions);
        if (budget < 0 || substitutions < 0) break;
        for (let i = 0; i < cursors.length; i++) cursors[i] -= offsets[i] + REPETITION_CONSTANTS.m2Shingle;
    }
    return cursors[1];
}

/** 即使没有段落边界，也可回溯至少三份几乎一致的副本。 */
export function findTailCopyEnd(text: string, probeEnd: number, keep: number, minPeriod: number): number | undefined {
    const { m2Ring, m2Stride, m2Shingle: anchorLength } = REPETITION_CONSTANTS;
    if (keep < minPeriod) return undefined;
    const window = m2Ring * m2Stride;
    let bestCopies = 2;
    let bestKeep = keep;
    for (const step of [0, 1, 3, 8, 16, 32]) {
        const offset = step * anchorLength;
        const end = probeEnd - offset;
        if (end < 3 * minPeriod) break;
        const search = text.slice(Math.max(0, end - window - anchorLength), end);
        const anchorStart = search.length - anchorLength;
        const anchor = search.slice(anchorStart);
        let before = anchorStart - minPeriod;
        // 同一个锚点可能在副本内多次出现，找到候选周期后仍要逐字验证。
        for (let attempt = 0; attempt < 3 && before >= 0; attempt++) {
            const previous = search.lastIndexOf(anchor, before);
            if (previous < 0) break;
            before = previous - 1;
            const last = end - anchorLength;
            let following = last;
            let next = end - search.length + previous;
            let start = previousCopyAnchor(text, anchor, next, last - next);
            if (start < 0 || !isNearCopy(text, start, next, last)) continue;

            let copies = 2;
            while (start > 0) {
                const earlier = previousCopyAnchor(text, anchor, start, next - start);
                if (earlier < 0 || !isNearCopy(text, earlier, start, next)) break;
                following = next;
                next = start;
                start = earlier;
                copies++;
            }
            if (copies < Math.max(3, bestCopies)) continue;
            // 锚点在副本内部，回溯它前面的内容以定位第一份副本的边界。
            const copyEnd = firstCopyEnd(text, start, next, following);
            // 局部变体里的锚点可能只能解释后几轮，成倍周期也可能覆盖相同范围。优先采用验证副本更多的锚点。
            if (copyEnd < keep && (copies > bestCopies || copyEnd > bestKeep)) {
                bestCopies = copies;
                bestKeep = copyEnd;
            }
        }
    }
    return bestCopies >= 3 ? bestKeep : undefined;
}
