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

import { Lexer } from 'marked';
import {
    REPETITION_CONSTANTS,
    findTailCopyEnd,
    hashShingle,
    updateFenceMarker,
    type RepetitionVerdict
} from './repetition-detector.js';

/**
 * 丢弃末尾与上文重复的段落。
 *
 * 退化循环的典型形态是「段落 A、段落 B、段落 A、段落 B…」反复出现。段落之间
 * 往往不是逐字相同（每次会换一两个词），所以这里用 shingle 重叠度判定「近似
 * 重复」：一段里大部分 shingle 在更早的段落中出现过，就认为它是循环的一部分。
 * 首次出现的那一份保留，避免把退化起点前的正常内容一起删掉。
 */
function dropRepeatedTailSegments(text: string, keep: number): number {
    if (keep <= 0) return 0;
    const segments = text.slice(0, keep).split('\n\n');
    if (segments.length <= 1) return keep;

    const { segmentShingle: gram, segmentSimThreshold } = REPETITION_CONSTANTS;
    const seenShingles = new Set<number>();
    const seenShort = new Set<string>();
    const repeated: boolean[] = [];

    for (const segment of segments) {
        const key = segment.trim();
        if (!key) {
            repeated.push(false);
            continue;
        }

        let isRepeated: boolean;
        if (key.length < gram) {
            // 短段落（如「（调用）」「好。」）用精确匹配，避免 shingle 太稀疏
            isRepeated = seenShort.has(key);
        } else {
            let total = 0;
            let duplicated = 0;
            for (let i = 0; i + gram <= key.length; i += 8) {
                total++;
                if (seenShingles.has(hashShingle(key, i, gram))) duplicated++;
            }
            isRepeated = total >= 3 && duplicated / total > segmentSimThreshold;
        }
        repeated.push(isRepeated);

        seenShort.add(key);
        for (let i = 0; i + gram <= key.length; i += 8) seenShingles.add(hashShingle(key, i, gram));
    }

    // 只回溯与截断点相连的重复段。跨过单处变体前，确认更早的段落也持续重复。
    let tail = segments.length - 1;
    while (tail > 0 && !segments[tail].trim()) tail--;
    if (!repeated[tail]) tail--;
    if (!repeated[tail]) return keep;

    let end = tail;
    let repeats = 1;
    while (end > 0) {
        if (repeated[end - 1]) end--;
        else if (repeated[end - 2] && (repeated[end - 3] || repeated[end - 4])) end -= 2;
        else break;
        repeats++;
    }
    if (repeats < 2) return keep;
    while (end > 1 && !segments[end - 1].trim()) end--;
    return segments.slice(0, end).join('\n\n').length;
}

function dropLongTailCopies(text: string, keep: number): number {
    const { m2Ring, m2Stride, m4MaxPeriod } = REPETITION_CONSTANTS;
    const probeEnd = Math.min(text.length, keep + m2Ring * m2Stride);
    return findTailCopyEnd(text, probeEnd, keep, m4MaxPeriod + 1) ?? keep;
}

const QUOTE_MARKER = /^ {0,3}>[ \t]?/;
const LIST_MARKER = /^( {0,3})([-+*]|\d{1,9}[.)])(?:( +)|$)/;
const THEMATIC_BREAK = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const markdownBlocks = Lexer.rules.block.gfm;

function interruptsMarkdownParagraph(line: string): boolean {
    return markdownBlocks.paragraph.exec(`x\n${line}\n`)?.[0] === 'x';
}

function markdownHtmlEnd(line: string, paragraph: boolean): RegExp | undefined {
    if (!/^ {0,3}</.test(line) || !markdownBlocks.html.test(line)) return;
    if (paragraph && !interruptsMarkdownParagraph(line)) return;
    const opening = line.trimStart();
    const rawTag = /^<(script|pre|style|textarea)(?=[\s/>])/i.exec(opening)?.[1];
    if (rawTag) return new RegExp(`</${rawTag}>`, 'i');
    if (opening.startsWith('<!--')) return /-->/;
    if (opening.startsWith('<?')) return /\?>/;
    if (opening.startsWith('<![CDATA[')) return /\]\]>/;
    if (/^<![A-Za-z]/.test(opening)) return />/;
    return /^ *\r?$/;
}

function expandMarkdownTabs(line: string): string {
    let expanded = 0;
    return line.replace(/\t/g, (_tab: string, offset: number) => {
        const width = 4 - ((offset + expanded) % 4);
        expanded += width - 1;
        return ' '.repeat(width);
    });
}

function closedDollarMath(
    lines: readonly string[],
    index: number,
    opening: string,
    containers: readonly (number | 'quote')[]
): number {
    const delimiter = /^\${1,2}\r?$/.test(opening) ? opening.replace(/\r$/, '') : undefined;
    if (!delimiter) return index;

    // KaTeX 只把成对的独占行定界符当作公式。从未闭合的候选中仍照常识别围栏。
    let escapedBreak = false;
    for (let i = index + 1; i < lines.length; i++) {
        let content = expandMarkdownTabs(lines[i]);
        for (const container of containers) {
            if (container === 'quote') {
                const quote = QUOTE_MARKER.exec(content);
                if (!quote) return index;
                content = content.slice(quote[0].length);
            } else if (content.startsWith(' '.repeat(container))) content = content.slice(container);
            else if (content.trim()) return index;
        }
        const raw = content.replace(/\r$/, '');
        if (!escapedBreak && raw === delimiter && i > index + 1) return i;
        escapedBreak = ((raw.match(/\\+$/)?.[0].length ?? 0) & 1) === 1;
    }
    return index;
}

/** 若截断点落在未闭合的 Markdown 围栏内，退到该围栏开始之前。 */
function retreatOutOfCodeFence(text: string, keep: number): number {
    const before = text.slice(0, keep);
    if (!before.includes('```') && !before.includes('~~~')) return keep;
    // 引用每行需要显式标记，列表后续行则使用该项内容的缩进宽度。
    const containers: (number | 'quote')[] = [];
    let fence = '';
    let htmlEnd: RegExp | undefined;
    let fenceStart = 0;
    let lineStart = 0;
    let paragraph = false;
    const lines = before.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const currentStart = lineStart;
        lineStart += line.length + 1;
        let content = expandMarkdownTabs(line);
        let depth = 0;
        for (const container of containers) {
            if (container === 'quote') {
                const quote = QUOTE_MARKER.exec(content);
                if (quote) content = content.slice(quote[0].length);
                else if (!(
                    typeof containers[depth + 1] === 'number' &&
                    (paragraph || fence) &&
                    content.startsWith('    ')
                ))
                    break;
            } else if (content.startsWith(' '.repeat(container))) {
                content = content.slice(container);
            } else if (content.trim()) break;
            depth++;
        }
        let siblingItem = typeof containers[depth] === 'number';
        if (depth < containers.length) {
            if (
                !fence &&
                !htmlEnd &&
                paragraph &&
                content.trim() &&
                containers.slice(depth).every((container) => typeof container === 'number') &&
                !interruptsMarkdownParagraph(content)
            )
                continue;
            fence = '';
            htmlEnd = undefined;
        }
        containers.length = depth;
        if (htmlEnd) {
            if (htmlEnd.test(content)) htmlEnd = undefined;
            continue;
        }
        if (!fence) {
            for (;;) {
                const quote = QUOTE_MARKER.exec(content);
                if (quote) {
                    containers.push('quote');
                    content = content.slice(quote[0].length);
                    paragraph = false;
                    siblingItem = false;
                    continue;
                }
                const list = LIST_MARKER.exec(content);
                if (!list || THEMATIC_BREAK.test(content)) break;
                const [, indent, marker, padding = ''] = list;
                if (
                    paragraph &&
                    !siblingItem &&
                    ((marker.length > 1 && Number(marker.slice(0, -1)) !== 1) || !content.slice(list[0].length).trim())
                )
                    break;
                const width =
                    indent.length + marker.length + (padding.length <= 4 && padding.length > 0 ? padding.length : 1);
                containers.push(width);
                content = content.slice(width);
                paragraph = false;
                siblingItem = false;
            }
        }
        if (!fence) {
            htmlEnd = markdownHtmlEnd(content, paragraph);
            if (htmlEnd) {
                if (htmlEnd.test(content)) htmlEnd = undefined;
                paragraph = false;
                continue;
            }
            const mathEnd = closedDollarMath(lines, i, content, containers);
            if (mathEnd > i) {
                while (i < mathEnd) lineStart += lines[++i].length + 1;
                paragraph = false;
                continue;
            }
        }
        const next = updateFenceMarker(content, fence);
        if (next && !fence) fenceStart = currentStart;
        paragraph =
            !fence &&
            !next &&
            Boolean(content.trim()) &&
            !/^(?: {0,3}#{1,6}(?:\s|$)| {4}|\t)/.test(content) &&
            !THEMATIC_BREAK.test(content);
        fence = next;
    }
    return fence ? before.slice(0, fenceStart).trimEnd().length : keep;
}

/**
 * 计算截断位置：
 * 1. 从退化起点向前回退到最近的段落边界，避免切在句子中间；
 * 2. 丢弃跨过截断点的长周期复读，或从重复尾段清掉循环遗留；
 * 3. 若仍落在未闭合的代码围栏内，继续退到围栏之前。
 */
export function findTruncationPoint(text: string, onset: number): number {
    const { boundaryBacktrack, checkInterval } = REPETITION_CONSTANTS;
    const clampedOnset = Math.max(0, Math.min(onset, text.length));
    const floor = Math.max(0, clampedOnset - boundaryBacktrack);
    const boundary = text.lastIndexOf('\n\n', clampedOnset);
    const initial = boundary > floor ? boundary : Math.max(0, clampedOnset - checkInterval);
    const longLoopKeep = dropLongTailCopies(text, initial);
    if (longLoopKeep < initial) return retreatOutOfCodeFence(text, longLoopKeep);

    // 去重与围栏回退可能互相触发（去重后落入围栏内），迭代到稳定为止
    let keep = initial;
    for (let round = 0; round < 3; round++) {
        const next = retreatOutOfCodeFence(text, dropRepeatedTailSegments(text, keep));
        if (next === keep) break;
        keep = next;
    }
    return Math.max(0, keep);
}

export function findRepetitionKeepChars(text: string, verdict: RepetitionVerdict): number {
    if (verdict.verifiedKeep !== undefined) return retreatOutOfCodeFence(text, verdict.verifiedKeep);
    if (verdict.exactStart !== undefined) {
        return retreatOutOfCodeFence(text, text.slice(0, verdict.exactStart).trimEnd().length);
    }
    if (verdict.metric === 'm4') return retreatOutOfCodeFence(text, verdict.onset);
    return findTruncationPoint(text, verdict.onset);
}
