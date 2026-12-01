import { describe, expect, jest, test } from '@jest/globals';

const sanitize = jest.fn((html: string) => `sanitized:${html}`);
jest.unstable_mockModule('dompurify', () => ({ default: { sanitize } }));

const { sanitizeEmailHtml, EMAIL_HTML_SANITIZE_CONFIG } =
    await import('../../../main/applications/mailbox/renderer/email-html-sanitizer.js');

describe('sanitizeEmailHtml', () => {
    test('调用 DOMPurify 并启用 html profile', () => {
        const html = '<img src=x onerror=alert(1)>';

        expect(sanitizeEmailHtml(html)).toBe(`sanitized:${html}`);
        expect(sanitize).toHaveBeenCalledWith(html, EMAIL_HTML_SANITIZE_CONFIG);
        expect(EMAIL_HTML_SANITIZE_CONFIG).toEqual({ USE_PROFILES: { html: true } });
    });

    test('空内容直接返回空串且不调用 DOMPurify', () => {
        sanitize.mockClear();

        expect(sanitizeEmailHtml('')).toBe('');
        expect(sanitize).not.toHaveBeenCalled();
    });
});
