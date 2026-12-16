import {
    dropUnsendableHeaderNames,
    isValidHeaderName,
    sanitizeOutboundHeaders,
    toLatin1HeaderValue
} from '../../../main/utils/http-headers.js';

describe('outbound header sanitation', () => {
    test('drops header names outside the RFC 7230 token grammar', () => {
        const sanitized = sanitizeOutboundHeaders({
            'x-valid': 'ok',
            '⛄': 'snow',
            '中文名': 'value',
            'x space': 'value'
        });

        expect(sanitized).toEqual({ 'x-valid': 'ok' });
    });

    test('folds non Latin-1 values instead of letting them reach undici', () => {
        const sanitized = sanitizeOutboundHeaders({ 'x-title': '⛄ 雪', 'x-cn': '排查预警' });

        expect(sanitized).toBeDefined();
        // The point is representability, not the exact replacement character.
        for (const value of Object.values(sanitized!)) {
            expect([...value].every((character) => (character.codePointAt(0) ?? 0) <= 0xff)).toBe(true);
        }
        expect(() => new Headers(sanitized)).not.toThrow();
    });

    test('removes line breaks that would split the header block', () => {
        expect(toLatin1HeaderValue('a\r\nb\nc')).toBe('a b c');
    });

    test('keeps a request that carries an emoji header constructible', () => {
        // Regression guard for the crash: undici rejects these names outright,
        // so sanitizing has to happen before the request is built.
        expect(() => new Headers({ '⛄': 'snow' })).toThrow();
        expect(() => new Headers(sanitizeOutboundHeaders({ '⛄': 'snow' }))).not.toThrow();
    });

    test('passes undefined through and preserves every valid header', () => {
        expect(sanitizeOutboundHeaders(undefined)).toBeUndefined();
        expect(
            sanitizeOutboundHeaders({ authorization: 'Bearer a', 'x-trace-id': 'trace-1', 'x-session': 'ses_1' })
        ).toEqual({ authorization: 'Bearer a', 'x-trace-id': 'trace-1', 'x-session': 'ses_1' });
    });

    test('accepts Headers and tuple input as well as plain records', () => {
        expect(sanitizeOutboundHeaders(new Headers({ 'x-a': '1' }))).toEqual({ 'x-a': '1' });
        expect(sanitizeOutboundHeaders([['x-b', '2']])).toEqual({ 'x-b': '2' });
    });

    test('recognizes only token-shaped names', () => {
        expect(isValidHeaderName('x-opencode-session')).toBe(true);
        expect(isValidHeaderName("x!#$%&'*+-.^_`|~1")).toBe(true);
        expect(isValidHeaderName('x-session ')).toBe(false);
        expect(isValidHeaderName('x:session')).toBe(false);
        expect(isValidHeaderName('')).toBe(false);
    });

    test('drops unsendable names from stored configuration and keeps values verbatim', () => {
        // Settings are parsed with `parse`: a schema error drops the entire
        // settings file back to defaults, which would wipe every provider and
        // API key of the users who hit this bug. Repairing keeps the rest — but
        // values must stay as typed, because the parse result is what gets
        // written back to setting.json.
        const repaired = dropUnsendableHeaderNames({ 'x-valid': '排查预警', '⛄': 'snow', '中文': 'v' });

        expect(repaired).toEqual({ 'x-valid': '排查预警' });
        expect(() => dropUnsendableHeaderNames({ '⛄': 'snow' })).not.toThrow();
        expect(dropUnsendableHeaderNames(undefined)).toBeUndefined();
    });

    test('folds control characters that undici rejects', () => {
        // undici rejects NUL and CR/LF in a value; tab is legal and must survive.
        expect(toLatin1HeaderValue('a\u0000b')).toBe('a b');
        expect(toLatin1HeaderValue('a\tb')).toBe('a\tb');
        expect(() => new Headers({ 'x-a': 'a\u0000b' })).toThrow();
        expect(() => new Headers(sanitizeOutboundHeaders({ 'x-a': 'a\u0000b' }))).not.toThrow();
    });
});
