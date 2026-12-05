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

import katex from 'katex';
import {
    Lexer,
    type MarkedExtension,
    type MarkedOptions,
    type RendererExtension,
    type TokenizerExtension
} from 'marked';
import { escapeHtml } from '../utils/escape.js';

const MAX_EXPRESSION_SCAN_LENGTH = 8192;
export const MAX_LATEX_EXPRESSION_LENGTH = 2048;
export const MAX_LATEX_EXPRESSIONS_PER_PARSE = 128;
const MAX_LATEX_HTML_PER_PARSE = 256 * 1024;
const RAW_CONTENT_OPEN = /^(?:<(?:code|pre|script|style|textarea)(?=[\s/>])|<!--)/i;
interface LatexRenderBudget {
    expressions: number;
    htmlLength: number;
}

export interface LatexMarkedOptions extends MarkedOptions {
    latexRenderBudget?: LatexRenderBudget;
}

const renderBudgets = new WeakMap<object, LatexRenderBudget>();

export function hasLatexMathDelimiters(text: string): boolean {
    return (text.includes('\\(') && text.includes('\\)')) || (text.includes('\\[') && text.includes('\\]'));
}

function isLineBreak(char: string | undefined): boolean {
    return char === '\n' || char === '\r';
}

function hasRawContentOpening(src: string, index: number): boolean {
    return src[index] === '<' && RAW_CONTENT_OPEN.test(src.slice(index, index + 12));
}

function findLatexMath(
    src: string,
    start: number,
    block: boolean
): { expressionStart: number; expressionEnd: number; end: number } | undefined {
    const lineStart = start;
    if (block) {
        while (start - lineStart < 3 && src[start] === ' ') start++;
    }
    const open = src[start + 1];
    if (src[start] !== '\\' || (open !== '[' && (block || open !== '('))) return;
    const close = open === '[' ? ']' : ')';
    const limit = Math.min(src.length - 2, start + 2 + MAX_EXPRESSION_SCAN_LENGTH);

    for (let index = start + 2; index <= limit; index++) {
        if (!block && src[index] === '`' && src[index - 1] !== '`') {
            const code = Lexer.rules.inline.normal.code.exec(src.slice(index, limit + 2));
            if (code) {
                if (/[\r\n]/.test(code[0])) return;
                index += code[0].length - 1;
                continue;
            }
        }
        if (isLineBreak(src[index])) {
            if (!block) return;
            let nextLine = index + 1;
            if (src[index] === '\r' && src[nextLine] === '\n') nextLine++;
            let fence = nextLine;
            while (fence - nextLine < 3 && src[fence] === ' ') fence++;
            if (src.startsWith('```', fence) || src.startsWith('~~~', fence) || hasRawContentOpening(src, fence))
                return;
            continue;
        }
        if (!block && hasRawContentOpening(src, index)) return;
        if (src[index] !== '\\') continue;
        const escaped = src[index + 1];
        if (escaped === close) {
            if (index === start + 2) return;
            let end = index + 2;
            if (block) {
                while (src[end] === ' ' || src[end] === '\t') end++;
                if (end < src.length && !isLineBreak(src[end])) return;
                if (src[end] === '\r' && src[end + 1] === '\n') end += 2;
                else if (isLineBreak(src[end])) end++;
            }
            return { expressionStart: start + 2, expressionEnd: index, end };
        }
        // A new opener belongs to a later expression. Leaving it for the next token also bounds scans of malformed input.
        if (escaped === '[' || escaped === '(') return;
        if (!isLineBreak(escaped)) index++;
    }
}

export function findDisplayMathBlockEnd(src: string, start: number): number | undefined {
    return findLatexMath(src, start, true)?.end;
}

function latexTokenizer(level: 'inline' | 'block'): TokenizerExtension & RendererExtension {
    const name = level === 'inline' ? 'inlineLatexMath' : 'blockLatexMath';
    return {
        name,
        level,
        // Marked's inline text tokenizer already stops at backslashes. A start hook would scan every remaining suffix.
        tokenizer(src) {
            const match = findLatexMath(src, 0, level === 'block');
            if (!match) return;
            return {
                type: name,
                raw: src.slice(0, match.end),
                text: src.slice(match.expressionStart, match.expressionEnd).trim(),
                displayMode: src[match.expressionStart - 1] === '['
            };
        },
        renderer({ raw, text, displayMode }) {
            const options = this.parser.options as LatexMarkedOptions;
            const budget = options.latexRenderBudget ??
                renderBudgets.get(this.parser) ?? { expressions: 0, htmlLength: 0 };
            renderBudgets.set(this.parser, budget);
            const fallback = () => (level === 'block' ? `<pre>${escapeHtml(raw)}</pre>\n` : escapeHtml(raw));
            if (
                text.length > MAX_LATEX_EXPRESSION_LENGTH ||
                budget.expressions >= MAX_LATEX_EXPRESSIONS_PER_PARSE ||
                budget.htmlLength >= MAX_LATEX_HTML_PER_PARSE
            ) {
                return fallback();
            }
            budget.expressions++;
            try {
                const html = katex.renderToString(text, { displayMode, throwOnError: false, strict: 'ignore' });
                budget.htmlLength += html.length;
                return budget.htmlLength <= MAX_LATEX_HTML_PER_PARSE
                    ? html + (level === 'block' ? '\n' : '')
                    : fallback();
            } catch {
                return fallback();
            }
        }
    };
}

export const latexMath: MarkedExtension = {
    extensions: [latexTokenizer('inline'), latexTokenizer('block')]
};
