import { describe, expect, test } from '@jest/globals';
import { redactUrlSecrets } from '../../../main/utils/log-redaction.js';

describe('redactUrlSecrets', () => {
    test('隐藏 dashboard URL 的 token', () => {
        expect(redactUrlSecrets('http://127.0.0.1:9100/dashboard/?token=secret-token')).toBe(
            'http://127.0.0.1:9100/dashboard/?token=***'
        );
    });

    test('保留其他 query 参数', () => {
        expect(redactUrlSecrets('http://127.0.0.1:9090/console?lang=en&token=secret&x=1')).toBe(
            'http://127.0.0.1:9090/console?lang=en&token=***&x=1'
        );
    });

    test('同时隐藏 access_token', () => {
        expect(redactUrlSecrets('https://example.com/cb?access_token=secret#frag')).toBe(
            'https://example.com/cb?access_token=***#frag'
        );
    });

    test('没有 token 时原样返回', () => {
        const url = 'http://127.0.0.1:9100/dashboard/?lang=en';
        expect(redactUrlSecrets(url)).toBe(url);
    });
});
