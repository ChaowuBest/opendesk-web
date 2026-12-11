import { describe, expect, test } from '@jest/globals';
import {
    shouldInjectAuthHeader,
    type AuthInjectionRequest
} from '../../../main/applications/agentgate/auth-injection-scope.js';

const base = (): AuthInjectionRequest => ({
    url: 'http://127.0.0.1:9100/api/v1/tool_calls',
    frameUrl: 'file:///opt/opendesk/index.html',
    frameIsTopLevel: true,
    webContentsType: 'window',
    gatePort: 9100,
    mossPort: 9090
});

describe('shouldInjectAuthHeader', () => {
    test('允许应用顶层窗口请求 AgentGate 端口', () => {
        expect(shouldInjectAuthHeader(base())).toBe(true);
    });

    test('允许应用顶层窗口请求 AgentMoss 端口', () => {
        expect(
            shouldInjectAuthHeader({
                ...base(),
                url: 'http://127.0.0.1:9090/console/api/config'
            })
        ).toBe(true);
    });

    test('端口不匹配时不注入', () => {
        expect(
            shouldInjectAuthHeader({
                ...base(),
                url: 'http://127.0.0.1:9200/api/v1/tool_calls'
            })
        ).toBe(false);
    });

    test('非 loopback 目标不注入', () => {
        expect(
            shouldInjectAuthHeader({
                ...base(),
                url: 'https://gateway.example.com/api/v1/tool_calls'
            })
        ).toBe(false);
    });

    test('第三方 https iframe 不注入（即使目标端口匹配）', () => {
        expect(
            shouldInjectAuthHeader({
                ...base(),
                frameUrl: 'https://evil.example.com/page',
                frameIsTopLevel: false
            })
        ).toBe(false);
    });

    test('第三方 defaultSession webview 不注入', () => {
        expect(
            shouldInjectAuthHeader({
                ...base(),
                frameUrl: 'https://evil.example.com/page',
                frameIsTopLevel: true,
                webContentsType: 'webview'
            })
        ).toBe(false);
    });

    test('sandbox iframe（origin=null）不注入', () => {
        expect(
            shouldInjectAuthHeader({
                ...base(),
                frameUrl: 'about:srcdoc',
                frameIsTopLevel: false
            })
        ).toBe(false);
    });

    test('AgentGate 看板 iframe 请求 Gate 端口时注入', () => {
        expect(
            shouldInjectAuthHeader({
                ...base(),
                url: 'http://127.0.0.1:9100/dashboard/stats',
                frameUrl: 'http://127.0.0.1:9100/dashboard/?token=abc',
                frameIsTopLevel: false
            })
        ).toBe(true);
    });

    test('AgentMoss console iframe 请求 Moss 端口时注入', () => {
        expect(
            shouldInjectAuthHeader({
                ...base(),
                url: 'http://127.0.0.1:9090/console/api/config',
                frameUrl: 'http://127.0.0.1:9090/console?lang=en',
                frameIsTopLevel: false,
                webContentsType: 'window'
            })
        ).toBe(true);
    });

    test('console iframe 跨端口请求 Gate 时不注入', () => {
        expect(
            shouldInjectAuthHeader({
                ...base(),
                url: 'http://127.0.0.1:9100/api/v1/tool_calls',
                frameUrl: 'http://127.0.0.1:9090/console',
                frameIsTopLevel: false
            })
        ).toBe(false);
    });

    test('frame 已销毁（frameUrl=null）时不注入', () => {
        expect(
            shouldInjectAuthHeader({
                ...base(),
                frameUrl: null,
                frameIsTopLevel: false
            })
        ).toBe(false);
    });

    test('内部应用壳 iframe（dev application.html）请求 Gate 端口时注入', () => {
        expect(
            shouldInjectAuthHeader({
                ...base(),
                url: 'http://127.0.0.1:9100/dashboard/',
                frameUrl: 'http://localhost:5173/application.html?applicationBundleName=agentgate',
                frameIsTopLevel: false,
                webContentsType: 'iframe'
            })
        ).toBe(true);
    });

    test('内部应用壳 iframe（打包 file:// application.html）请求 Gate 端口时注入', () => {
        expect(
            shouldInjectAuthHeader({
                ...base(),
                url: 'http://127.0.0.1:9100/dashboard/',
                frameUrl: 'file:///opt/opendesk/application.html?applicationBundleName=agentgate',
                frameIsTopLevel: false,
                webContentsType: 'iframe'
            })
        ).toBe(true);
    });
});
