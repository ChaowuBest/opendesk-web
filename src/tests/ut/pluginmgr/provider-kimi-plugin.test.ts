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
const CREDENTIAL_FILE = 'kimi-credential.json';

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

function readJson(file: string): any {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

function credentialPath(pluginId: string): string {
    return path.join(getPluginDataDirectory(pluginId), CREDENTIAL_FILE);
}

function jsonResponse(value: unknown): Response {
    return new Response(JSON.stringify(value), {
        status: 200,
        headers: { 'content-type': 'application/json' }
    });
}

describe('Kimi 模型供应商插件', () => {
    beforeEach(async () => {
        await getPluginHost().dispose();
        Setting.getInstance().setData({});
        fs.rmSync(getPluginDataDirectory('provider-kimi'), { recursive: true, force: true });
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
        const pluginId = await activatePlugin('provider-kimi');
        expect(
            Setting.getInstance()
                .getData()
                .providers.find((provider) => provider.name === 'kimi')
        ).toMatchObject({
            auth_provider: 'kimi',
            auth_plugin_id: 'provider-kimi',
            base_url: 'https://api.kimi.com/coding/v1'
        });

        let openedUrl = '';
        setPlatform({
            fetch: (input: string | URL, init?: RequestInit) => global.fetch(input, init),
            openExternal: async (url: string) => {
                openedUrl = url;
            }
        } as any);

        const baseNow = Date.now();
        const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(baseNow);
        const originalFetch = global.fetch;
        let tokenPolls = 0;
        global.fetch = jest.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === 'https://auth.kimi.com/api/oauth/device_authorization') {
                return jsonResponse({
                    device_code: 'device-code',
                    user_code: 'KIMI-CODE',
                    verification_uri: 'https://www.kimi.com/code/device',
                    verification_uri_complete: 'https://www.kimi.com/code/device?code=KIMI-CODE',
                    expires_in: 900,
                    interval: 1
                });
            }
            if (url === 'https://auth.kimi.com/api/oauth/token') {
                tokenPolls += 1;
                if (tokenPolls === 1) {
                    return new Response(JSON.stringify({ error: 'authorization_pending' }), {
                        status: 400,
                        headers: { 'content-type': 'application/json' }
                    });
                }
                return jsonResponse({
                    access_token: 'kimi_access',
                    refresh_token: 'kimi_refresh',
                    expires_in: 3600,
                    scope: 'kimi-code',
                    token_type: 'Bearer'
                });
            }
            if (url === 'https://api.kimi.com/coding/v1/models') {
                return jsonResponse({
                    data: [{ id: 'kimi-k3', context_length: 1000000, supports_image_in: true }]
                });
            }
            throw new Error(`unexpected fetch: ${url}`);
        }) as typeof fetch;

        try {
            const started = await modelAuthService.startLogin('kimi', 'kimi-device');
            expect(openedUrl).toBe('https://www.kimi.com/code/device?code=KIMI-CODE');
            // complete URL 已内嵌 code 并自动打开浏览器，不再展示设备码，避免闪烁。
            expect(started.state).toEqual({ status: 'waiting' });

            nowSpy.mockReturnValue(baseNow + 5000);
            expect(await modelAuthService.pollLogin(started.flowId)).toMatchObject({ status: 'waiting' });

            nowSpy.mockReturnValue(baseNow + 20000);
            expect(await modelAuthService.pollLogin(started.flowId)).toMatchObject({ status: 'completed' });

            expect(readJson(credentialPath(pluginId))).toMatchObject({
                accessToken: 'kimi_access',
                refreshToken: 'kimi_refresh'
            });
            expect(
                Setting.getInstance()
                    .getData()
                    .models.find((model) => model.alias === 'kimi/kimi-k3')
            ).toMatchObject({ provider_name: 'kimi', model_name: 'kimi-k3', vision: true });

            const headers = await runPluginChatHeaders({
                model: { provider: { providerName: 'kimi', baseUrl: 'https://api.kimi.com/coding/v1' } }
            });
            expect(headers.Authorization).toBe('Bearer kimi_access');

            await modelAuthService.logout('kimi');
            const afterLogout = Setting.getInstance().getData();
            expect(afterLogout.models.filter((model) => model.provider_name === 'kimi')).toHaveLength(0);
            expect(afterLogout.providers.find((provider) => provider.name === 'kimi')).toBeDefined();
        } finally {
            nowSpy.mockRestore();
            global.fetch = originalFetch;
        }
    });
});
