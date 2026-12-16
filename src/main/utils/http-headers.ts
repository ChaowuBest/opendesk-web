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

/**
 * Outbound HTTP header hygiene.
 *
 * undici converts header names and values to ByteString, which rejects every
 * code point above 255, and it also rejects control characters inside a value.
 * Either failure throws inside `Headers.set`, and because that happens while
 * the request is being built it surfaces as an uncaught exception rather than a
 * failed request — which takes the whole process down.
 *
 * Values are folded to Latin-1 (the same treatment the model adapters already
 * apply to their custom headers). Names cannot be folded without changing
 * which header they are, so a name outside the RFC 7230 token grammar is
 * dropped and logged instead.
 */

import iconv from 'iconv-lite';

import { logger } from './logger.js';

/** RFC 7230 `token`, the only grammar undici accepts for a header name. */
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Control characters a header value may not contain. Horizontal tab is a legal
 * `field-content` character, so it is the one C0 control that is kept.
 */
function isForbiddenValueCharacter(codePoint: number): boolean {
    return (codePoint < 0x20 && codePoint !== 0x09) || codePoint === 0x7f;
}

export function isValidHeaderName(name: string): boolean {
    return HEADER_NAME_PATTERN.test(name);
}

/**
 * Fold a header value to Latin-1 and drop the characters HTTP forbids.
 *
 * Control characters are replaced with a space rather than removed so that
 * `a\r\nb` does not silently become the single token `ab`.
 */
export function toLatin1HeaderValue(value: string): string {
    let folded = '';
    let pendingSpace = false;
    for (const character of value) {
        if (isForbiddenValueCharacter(character.codePointAt(0) ?? 0)) {
            pendingSpace = folded.length > 0;
            continue;
        }
        if (pendingSpace) {
            folded += ' ';
            pendingSpace = false;
        }
        folded += character;
    }
    if (pendingSpace) {
        folded += ' ';
    }
    return iconv.encode(folded, 'latin1').toString('latin1');
}

function headerEntries(headers: HeadersInit): Array<[string, string]> {
    if (typeof Headers !== 'undefined' && headers instanceof Headers) {
        return [...headers.entries()];
    }
    if (Array.isArray(headers)) {
        return headers.map(([name, value]) => [String(name), String(value)]);
    }
    return Object.entries(headers).map(([name, value]) => [name, String(value)]);
}

/**
 * Keep only the headers undici can represent, folding values and dropping
 * names outside the token grammar. Returns `undefined` for `undefined` input so
 * callers can pass the result straight through to `fetch`.
 */
export function sanitizeOutboundHeaders(headers: HeadersInit | undefined): Record<string, string> | undefined {
    if (!headers) {
        return undefined;
    }
    const sanitized: Record<string, string> = {};
    for (const [rawName, rawValue] of headerEntries(headers)) {
        const name = rawName.trim();
        if (!isValidHeaderName(name)) {
            // Naming the dropped header is what makes the failure diagnosable:
            // the alternative is a ByteString TypeError with no attribution.
            logger.warn(`[http] dropping outbound header with an invalid name: ${JSON.stringify(name)}`);
            continue;
        }
        sanitized[name] = toLatin1HeaderValue(rawValue);
    }
    return sanitized;
}

function isSendableHeader([name, value]: [string, string]): boolean {
    return isValidHeaderName(name) && toLatin1HeaderValue(value) === value;
}

/**
 * Sanitize the headers of a request on its way into a platform transport.
 *
 * An `init` whose headers are already sendable is returned as is. Rebuilding
 * them would lowercase names held by a `Headers` instance and collapse repeated
 * tuples, changing requests that were never at risk.
 */
export function sanitizeRequestInit(init: RequestInit | undefined): RequestInit | undefined {
    if (!init?.headers || headerEntries(init.headers).every(isSendableHeader)) {
        return init;
    }
    return { ...init, headers: sanitizeOutboundHeaders(init.headers) };
}

/**
 * Drop stored header names that can never be sent, leaving values untouched.
 *
 * Used by the settings schema: an unusable name is worth discarding, but
 * rewriting a value here would persist the fold to disk and destroy what the
 * user actually typed. Values are folded per request by
 * `sanitizeOutboundHeaders`, which leaves `setting.json` readable.
 */
export function dropUnsendableHeaderNames(
    headers: Record<string, string> | undefined
): Record<string, string> | undefined {
    if (!headers) {
        return headers;
    }
    const kept: Record<string, string> = {};
    for (const [rawName, value] of Object.entries(headers)) {
        const name = rawName.trim();
        if (!isValidHeaderName(name)) {
            logger.warn(`[http] dropping configured header with an invalid name: ${JSON.stringify(name)}`);
            continue;
        }
        kept[name] = value;
    }
    return kept;
}
