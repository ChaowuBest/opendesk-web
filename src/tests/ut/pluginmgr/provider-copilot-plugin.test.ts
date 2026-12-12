import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { jest } from '@jest/globals';
import { getPluginHost } from '../../../main/applications/pluginmgr/runtime/host.js';
import { runPluginChatHeaders } from '../../../main/applications/pluginmgr/runtime/hooks.js';
import { getPluginDataDirectory } from '../../../main/applications/pluginmgr/management/paths.js';
import { Setting } from '../../../main/utils/setting.js';
import { modelAuthService } from '../../../main/applications/modelauth/service.js';
import { setPlatform } from '../../../platforms/base.js';

const PLUGINS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../resources/plugins');

async function activatePlugin(directoryName: string): Promise<string> {
    const pluginDirectory = path.join(PLUGINS_ROOT, directoryName);
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginDirectory, 'opendesk.plugin.json'), 'utf-8')) as {
        id: string;
        entry: string;
    };
    const entryUrl = `${pathToFileURL(path.join(pluginDirectory, manifest.entry)).href}?ts=${Date.now()}-${Math.random()}`;
    const module = (await import(entryUrl)) as { default: unknown };
    await getPluginHost().activate(module.default as any, { origin: `test:${manifest.id}` });
    return manifest.id;
}

function jsonResponse(value: unknown): Response {
    return new Response(JSON.stringify(value), {
        status: 200,
        headers: { 'content-type': 'application/json' }
    });
}

describe('Copilot 模型供应商插件', () => {
    beforeEach(async () => {
        await getPluginHost().dispose();
        Setting.getInstance().setData({});
        fs.rmSync(getPluginDataDirectory('provider-copilot'), { recursive: true, force: true });
        setPlatform({
            fetch: (input: string | URL, init?: RequestInit) => global.fetch(input, init),
            openExternal: async () => undefined
        } as any);
    });

    afterEach(async () => {
        await getPluginHost().dispose();
        Setting.getInstance().setData({});
    });

    test('设备码登录写入凭据、刷新模型并注入请求头', async () => {
        await activatePlugin('provider-copilot');
        expect(
            Setting.getInstance()
                .getData()
                .providers.find((provider) => provider.name === 'github-copilot')
        ).toMatchObject({
            auth_provider: 'github-copilot',
            auth_plugin_id: 'provider-copilot',
            base_url: 'https://api.githubcopilot.com'
        });
        expect(
            Setting.getInstance()
                .getData()
                .models.filter((model) => model.provider_name === 'github-copilot')
        ).toHaveLength(0);

        const requestHeaders = {
            model: { provider: { providerName: 'github-copilot', baseUrl: 'https://api.githubcopilot.com' } }
        };
        await expect(runPluginChatHeaders(requestHeaders)).rejects.toThrow('model_auth.not_logged_in');

        const baseNow = Date.now();
        const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(baseNow);
        const originalFetch = global.fetch;
        global.fetch = jest.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === 'https://github.com/login/device/code') {
                return jsonResponse({
                    device_code: 'device-code',
                    user_code: 'ABCD-EFGH',
                    verification_uri: 'https://github.com/login/device',
                    expires_in: 900,
                    interval: 1
                });
            }
            if (url === 'https://github.com/login/oauth/access_token') {
                return jsonResponse({ access_token: 'ghu_test' });
            }
            if (url === 'https://api.github.com/copilot_internal/v2/token') {
                return jsonResponse({ token: 'copilot_access', expires_at: Math.floor(baseNow / 1000) + 3600 });
            }
            if (url === 'https://api.github.com/user') {
                return jsonResponse({ id: 1, login: 'octocat', name: 'Octo Cat' });
            }
            if (url === 'https://api.githubcopilot.com/models') {
                return jsonResponse({
                    data: [
                        {
                            id: 'mock-model',
                            capabilities: { type: 'chat', limits: { max_context_window_tokens: 128000 } },
                            supported_endpoints: ['/chat/completions'],
                            model_picker_enabled: true
                        },
                        {
                            id: 'responses-only',
                            capabilities: { type: 'chat' },
                            supported_endpoints: ['/responses'],
                            model_picker_enabled: true
                        }
                    ]
                });
            }
            throw new Error(`unexpected fetch: ${url}`);
        }) as typeof fetch;

        try {
            const started = await modelAuthService.startLogin('github-copilot', 'github-device');
            expect(started.state).toMatchObject({
                status: 'device-code',
                code: 'ABCD-EFGH',
                verificationUrl: 'https://github.com/login/device'
            });

            nowSpy.mockReturnValue(baseNow + 5000);
            expect(await modelAuthService.pollLogin(started.flowId)).toMatchObject({
                status: 'completed',
                account: { username: 'octocat', displayName: 'Octo Cat' }
            });

            const data = Setting.getInstance().getData();
            expect(data.models.some((model) => model.alias === 'github-copilot/mock-model')).toBe(true);
            expect(data.models.some((model) => model.alias === 'github-copilot/responses-only')).toBe(false);

            const headers = await runPluginChatHeaders(requestHeaders);
            expect(headers.Authorization).toBe('Bearer copilot_access');
            expect(headers['Copilot-Integration-Id']).toBe('vscode-chat');
            expect(headers['Editor-Version']).toBe('vscode/1.107.0');

            await modelAuthService.logout('github-copilot');
            const afterLogout = Setting.getInstance().getData();
            expect(afterLogout.models.filter((model) => model.provider_name === 'github-copilot')).toHaveLength(0);
            expect(afterLogout.providers.find((provider) => provider.name === 'github-copilot')).toBeDefined();
        } finally {
            nowSpy.mockRestore();
            global.fetch = originalFetch;
        }
    });
});
