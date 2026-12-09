import { describe, expect, test } from '@jest/globals';
import { DEFAULT_GATEWAY_URL, normalizeGatewayUrl } from '../../../main/applications/a2a/service/client.js';

describe('A2A gateway URL', () => {
    test('defaults to loopback instead of a hard-coded public address', () => {
        expect(normalizeGatewayUrl('')).toBe(DEFAULT_GATEWAY_URL);
        expect(DEFAULT_GATEWAY_URL).toBe('http://127.0.0.1:8080');
    });

    test('accepts https for remote gateways', () => {
        expect(normalizeGatewayUrl('https://a2a.example.com/gateway/')).toBe('https://a2a.example.com/gateway');
    });

    test('accepts plain http only for loopback gateways', () => {
        expect(normalizeGatewayUrl('http://localhost:8080')).toBe('http://localhost:8080');
        expect(normalizeGatewayUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
        expect(() => normalizeGatewayUrl('http://192.168.1.10:8080')).toThrow(/https/);
        expect(() => normalizeGatewayUrl('http://1.92.70.52:8080')).toThrow(/https/);
    });

    test('rejects non-http protocols and URL credentials', () => {
        expect(() => normalizeGatewayUrl('file:///tmp/gateway')).toThrow(/http\/https/);
        expect(() => normalizeGatewayUrl('https://user:pass@a2a.example.com')).toThrow(/用户名或密码/);
        expect(() => normalizeGatewayUrl('not a url')).toThrow(/合法 URL/);
    });
});
