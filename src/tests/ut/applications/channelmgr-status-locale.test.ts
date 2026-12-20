import { expect, jest, test } from '@jest/globals';
import type { Channel } from '../../../../packages/plugin-sdk/src/index.js';
import { createNativeChannelPluginEntry } from '../../../main/applications/channelmgr/native-channel.js';
import { CreateFeishuBotTool, LoginChannelTool } from '../../../main/applications/channelmgr/tools.js';
import { ToolCall } from '../../../main/aikernel/messages.js';
import { setPlatform, type AbstractPlatform } from '../../../platforms/base.js';
import { NotificationManager } from '../../../main/utils/notificationmgr.js';
import { ChannelMgrApplication } from '../../../main/applications/channelmgr/app.js';
import { WechatChannel } from '../../../../resources/plugins/weixin/wechat.mjs';
import { FeishuChannel } from '../../../../resources/plugins/feishu/feishu.mjs';
import { getLocale, getRuntimeLocale, setRuntimeLocale } from '../../../locale/index.js';

test('WeChat sends the active language in each account status', async () => {
    const channel = new WechatChannel();
    const setStatus = jest.fn();
    let locale = 'zh-CN';
    channel.loadAccounts = () => ({ one: { token: 'test' } });
    channel._post = jest
        .fn<() => Promise<unknown>>()
        .mockImplementationOnce(async () => {
            locale = 'fr-FR';
            return { msgs: [] };
        })
        .mockRejectedValue(Object.assign(new Error(), { name: 'AbortError' }));
    channel.setChannelRuntimeContext({
        get locale() {
            return locale;
        },
        setStatus
    });
    await channel.start({ accountId: 'one' });
    expect(setStatus.mock.calls).toEqual([
        [{ online: true, statusText: '连接中' }, 'one'],
        [{ online: true, statusText: 'Connecté' }, 'one']
    ]);
});

test('Feishu formats the reconnect delay before reporting it', async () => {
    const channel = new FeishuChannel();
    const setStatus = jest.fn();
    channel.setChannelRuntimeContext({ locale: 'en-US', setStatus });
    channel._runningAccounts.add('two');
    try {
        channel._scheduleReconnect('two');
        expect(setStatus).toHaveBeenCalledWith(
            { online: false, statusText: 'Disconnected. Reconnecting in 5 s.' },
            'two'
        );
    } finally {
        await channel.stop('two');
    }
});

test('the host displays plugin status text verbatim, including key-like strings', () => {
    const app = Object.create(ChannelMgrApplication.prototype);
    app.plugins = [];
    app.channelStates = new Map([
        [
            'custom:one',
            {
                channelId: 'custom',
                label: 'Custom',
                status: { online: true, statusText: 'channel.status.connected' }
            }
        ]
    ]);
    expect(app.getChannelStates()[0].status.statusText).toBe('channel.status.connected');
});

test('a startup status reported by the plugin survives the host startup probe', async () => {
    const app = Object.create(ChannelMgrApplication.prototype);
    app.channelStates = new Map();
    app.plugins = [];
    app.getChannelConfig = () => ({});
    app.notifyStateChange = jest.fn();
    app.emitEvent = jest.fn();
    const status = { online: false, statusText: 'Connexion interrompue. Reconnexion dans 5 s.' };
    await app.startChannelPlugin({
        id: 'feishu',
        channelPlugin: {
            id: 'feishu',
            meta: { label: 'Feishu' },
            config: { listAccountIds: () => ['two'], resolveAccount: () => ({}) },
            gateway: {
                startAccount: async (ctx: { setStatus: (value: typeof status) => void }) => ctx.setStatus(status)
            }
        }
    });
    expect(app.getChannelStates()[0].status).toMatchObject(status);
    expect(app.emitEvent).not.toHaveBeenCalledWith('channel:connected', expect.anything());
});

test('the ready notification uses the localized provider name and the original account name', async () => {
    const app = Object.create(ChannelMgrApplication.prototype);
    app.channelStates = new Map();
    app.plugins = [];
    app.getChannelConfig = () => ({});
    app.notifyStateChange = jest.fn();
    app.emitEvent = jest.fn();
    const notification = jest.spyOn(NotificationManager.getInstance(), 'info').mockImplementation(() => {});
    const previous = getRuntimeLocale();
    try {
        setRuntimeLocale('en-US');
        for (const [id, label, expected] of [
            ['weixin', '微信', 'WeChat'],
            ['feishu', '飞书', 'Feishu'],
            ['telegram', 'Telegram Bot', 'Telegram Bot'],
            ['custom-channel', 'Custom channel', 'Custom channel']
        ]) {
            const channel = id === 'feishu' ? new FeishuChannel() : id === 'weixin' ? new WechatChannel() : undefined;
            channel?.setChannelRuntimeContext({
                get locale() {
                    return getLocale();
                }
            });
            const accountName = '我的助手';
            const entry = {
                id,
                channelPlugin: {
                    id,
                    get meta() {
                        return channel?.meta ?? { label };
                    },
                    config: { listAccountIds: () => ['id-1'], resolveAccount: () => ({ accountName }) },
                    gateway: { startAccount: async () => {} }
                }
            };
            app.plugins.push(entry);
            await app.startChannelPlugin(entry);
            expect(notification).toHaveBeenLastCalledWith(
                expect.any(String),
                expect.any(String),
                expected + ' ' + accountName + ' ready'
            );
        }
        setRuntimeLocale('zh-CN');
        expect(app.getChannelStates().map((state: { label: string }) => state.label)).toEqual([
            '微信',
            '飞书',
            'Telegram Bot',
            'Custom channel'
        ]);
    } finally {
        setRuntimeLocale(previous);
        notification.mockRestore();
    }
});

test('设置页扫码事件与返回值使用相同的本地化结果，保留插件消息', async () => {
    const previous = getRuntimeLocale();
    try {
        setRuntimeLocale('en-US');
        const app = Object.create(ChannelMgrApplication.prototype);
        const loginWithQrWait = jest
            .fn<() => Promise<object>>()
            .mockResolvedValueOnce({ connected: true })
            .mockResolvedValueOnce({ connected: true, message: 'Custom welcome' })
            .mockResolvedValueOnce({ connected: false })
            .mockResolvedValueOnce({ connected: false, message: 'Custom failure' });
        const gateway = { loginWithQrStart: async () => ({ qrDataUrl: 'qr' }), loginWithQrWait };
        app.plugins = [{ id: 'feishu', channelPlugin: { id: 'feishu', gateway } }];
        app.getChannelDisplayName = () => 'Feishu';
        app.emitEvent = jest.fn();
        app.restartChannelPlugin = jest.fn();
        for (const expected of [
            { phase: 'success', message: 'Signed in to Feishu' },
            { phase: 'success', message: 'Custom welcome' },
            { phase: 'error', error: 'Sign-in failed' },
            { phase: 'error', error: 'Custom failure' }
        ]) {
            await expect(app.startQrLogin('feishu')).resolves.toMatchObject(expected);
            expect(app.emitEvent).toHaveBeenLastCalledWith('channel:loginStatus', expect.objectContaining(expected));
        }
    } finally {
        setRuntimeLocale(previous);
    }
});

test('CLI 扫码登录按当前语言显示进度，和 GUI 一样只追加自定义成功消息', async () => {
    const previous = getRuntimeLocale();
    try {
        setRuntimeLocale('en-US');
        const app = Object.create(ChannelMgrApplication.prototype);
        app.getChannelDisplayName = () => 'Feishu';
        const tool = new LoginChannelTool(app);
        const call = new ToolCall(0, 'login', 'loginChannel', '{}');
        call.result_object = { phase: 'init', channelId: 'feishu' };
        expect(tool.renderToolCallCli(call, 80)?.join('')).toContain('Starting sign-in to Feishu');
        call.result_object = {
            phase: 'polling',
            channelId: 'feishu',
            qr_ascii: 'QR',
            verification_url: 'https://example.org'
        };
        const progress = tool.renderToolCallCli(call, 80)?.join('\n');
        expect(progress).toContain('Scan to sign in to Feishu');
        expect(progress).toContain('QR');
        expect(progress).toContain('https://example.org');
        expect(progress).toContain('Waiting for scan');

        const success = { phase: 'success', channelId: 'feishu' };
        call.result_object = { ...success, message: '飞书 登录成功', isStandardSignInMessage: true };
        expect(tool.renderToolCallCli(call, 80)).toEqual(['  ✅ Signed in to Feishu']);
        expect(await tool.renderToolCall(call)).not.toContain('飞书 登录成功');
        call.result_object = { ...success, message: 'Custom account linked' };
        expect(tool.renderToolCallCli(call, 80)).toEqual(['  ✅ Signed in to Feishu', '     Custom account linked']);
        expect(await tool.renderToolCall(call)).toContain('Custom account linked');
    } finally {
        setRuntimeLocale(previous);
    }
});

test.each([
    { missing: true, reason: 'Channel feishu not found' },
    { unsupported: true, reason: 'Feishu does not support QR code sign-in' },
    { start: {}, reason: 'Could not generate a QR code' },
    { start: { message: 'Custom QR error' }, reason: 'Custom QR error' },
    { wait: { connected: false }, reason: 'Unknown error' },
    { wait: { connected: false, message: 'Custom failure' }, reason: 'Custom failure' }
])('CLI 渠道登录失败时显示当前语言的提示并保留插件原因：$reason', async (scenario) => {
    const previous = getRuntimeLocale();
    try {
        setRuntimeLocale('en-US');
        const app = Object.create(ChannelMgrApplication.prototype);
        const gateway = scenario.unsupported
            ? undefined
            : {
                  loginWithQrStart: async () => scenario.start ?? { qrDataUrl: 'qr' },
                  loginWithQrWait: async () => scenario.wait
              };
        app.plugins = scenario.missing ? [] : [{ id: 'feishu', channelPlugin: { id: 'feishu', gateway } }];
        app.getChannelDisplayName = () => 'Feishu';
        const tool = new LoginChannelTool(app);
        const call = new ToolCall(0, 'login', 'loginChannel', '{}');
        const result = {
            updateResultObject: (state: object) => {
                call.result_object = state;
            }
        };
        await expect((tool as any).run({ channelId: 'feishu', accountId: 'default' }, result)).rejects.toThrow(
            scenario.reason
        );
        expect(tool.renderToolCallCli(call, 80)).toEqual(['  ❌ Sign-in failed: ' + scenario.reason]);
    } finally {
        setRuntimeLocale(previous);
    }
});

test.each([
    ['zh-CN', '飞书 不支持扫码登录'],
    ['en-US', 'Feishu does not support QR code sign-in']
])('原生渠道声明不支持扫码时，按 %s 返回登录错误', async (locale, reason) => {
    const previous = getRuntimeLocale();
    try {
        setRuntimeLocale(locale);
        const channel: Pick<Channel, 'meta' | 'capabilities' | 'supportLoginWithQr'> = {
            meta: { id: 'feishu', label: { zh: '飞书', en: 'Feishu' } },
            capabilities: { chatTypes: ['direct'] },
            supportLoginWithQr: false
        };
        const app = Object.create(ChannelMgrApplication.prototype);
        app.plugins = [createNativeChannelPluginEntry(channel as Channel, {} as any)];
        await expect(app.loginChannel('feishu')).resolves.toEqual({ phase: 'error', error: reason });
    } finally {
        setRuntimeLocale(previous);
    }
});

test.each([
    ['fr-FR', 'App ID et App Secret sont obligatoires.', 'Le délai de scan est écoulé. Le code QR a expiré.'],
    ['es-419', 'Se requieren el App ID y el App Secret.', 'Se agotó el tiempo para escanear. El código QR venció.'],
    ['pt-BR', 'O App ID e o App Secret são obrigatórios.', 'O tempo para escanear acabou. O código QR expirou.']
])('飞书插件按 %s 生成凭证和扫码错误文案', async (locale, credentials, timeout) => {
    const channel = new FeishuChannel();
    channel.setChannelRuntimeContext({ locale });
    await expect(channel.loginAccountWithParams({})).rejects.toMatchObject({ message: 'feishu: ' + credentials });
    channel._qrSessions = { demo: { device_code: 'demo', interval: 0.001 } };
    channel._feishuAuthPoll = async () => ({ error: 'expired_token' });
    await expect(channel.loginAccountWithQrWait({ sessionKey: 'demo' })).rejects.toMatchObject({
        message: 'feishu: ' + timeout
    });
});

test('飞书插件在英文环境下本地化扫码初始化失败和拒绝授权', async () => {
    const channel = new FeishuChannel();
    channel.setChannelRuntimeContext({ locale: 'en-US' });
    channel._feishuAuthInit = async () => ({ supported_auth_methods: [] });
    await expect(channel.getAccountLoginQr()).rejects.toThrow('Creating a bot by scanning a QR code is not supported');
    channel._feishuAuthInit = async () => ({ supported_auth_methods: ['client_secret'] });
    channel._feishuAuthBegin = async () => ({});
    await expect(channel.getAccountLoginQr()).rejects.toThrow('Invalid response when requesting a QR code');
    channel._qrSessions = { demo: { device_code: 'demo', interval: 0.001 } };
    channel._feishuAuthPoll = async () => ({ error: 'access_denied' });
    await expect(channel.loginAccountWithQrWait({ sessionKey: 'demo' })).rejects.toThrow('Authorization denied');
});

test('独立创建飞书机器人时 CLI 进度和扫码初始化错误使用当前语言', async () => {
    const previous = getRuntimeLocale();
    const fetch = jest
        .fn<AbstractPlatform['fetch']>()
        .mockResolvedValueOnce(Response.json({ supported_auth_methods: [] }))
        .mockResolvedValueOnce(Response.json({ supported_auth_methods: ['client_secret'] }))
        .mockResolvedValueOnce(Response.json({ device_code: 'private-code' }));
    setPlatform({ fetch } as unknown as AbstractPlatform);
    try {
        setRuntimeLocale('en-US');
        const tool = new CreateFeishuBotTool();
        const call = new ToolCall(0, 'bot', 'createFeishuBot', '{}');
        call.result_object = { phase: 'init' };
        expect(tool.renderToolCallCli(call, 80)?.join('')).toContain('Connecting to Feishu');
        call.result_object = { phase: 'polling', qr_ascii: 'QR', verification_url: 'https://example.org' };
        const progress = tool.renderToolCallCli(call, 80)?.join(' ');
        expect(progress).toContain('Scan to create a Feishu bot');
        expect(progress).toContain('Waiting for scan');
        expect(progress).toContain('https://example.org');
        call.result_object = { phase: 'success' };
        expect(tool.renderToolCallCli(call, 80)?.join('')).toContain('Feishu bot created');
        const result = { updateResultObject: jest.fn() };
        for (const error of [
            'Creating a bot by scanning a QR code is not supported in this environment.',
            'Invalid response when requesting a QR code.'
        ]) {
            await expect((tool as any).run({}, result)).rejects.toThrow(error);
            expect(result.updateResultObject).toHaveBeenLastCalledWith({ phase: 'error', error });
        }
    } finally {
        setRuntimeLocale(previous);
        setPlatform(null as unknown as AbstractPlatform);
    }
});

test('创建飞书机器人时拒绝授权的错误按当前语言写入卡片', async () => {
    const previous = getRuntimeLocale();
    const fetch = jest
        .fn<AbstractPlatform['fetch']>()
        .mockResolvedValueOnce(Response.json({ supported_auth_methods: ['client_secret'] }))
        .mockResolvedValueOnce(
            Response.json({ device_code: 'demo', verification_uri_complete: 'https://example.org', interval: 0.001 })
        )
        .mockResolvedValue(Response.json({ error: 'access_denied' }));
    setPlatform({ fetch } as unknown as AbstractPlatform);
    try {
        setRuntimeLocale('en-US');
        const result = { updateResultObject: jest.fn() };
        const error = 'Authorization denied. The bot was not created.';
        await expect((new CreateFeishuBotTool() as any).run({}, result)).rejects.toThrow(error);
        expect(result.updateResultObject).toHaveBeenLastCalledWith({ phase: 'error', error });
    } finally {
        setRuntimeLocale(previous);
        setPlatform(null as unknown as AbstractPlatform);
    }
});

test('扫码失败后切换语言或卸载插件，历史卡片仍展示原始错误', async () => {
    const previousLocale = getRuntimeLocale();
    try {
        setRuntimeLocale('zh-CN');
        const app = Object.create(ChannelMgrApplication.prototype);
        const channel = new FeishuChannel();
        channel.setChannelRuntimeContext({ locale: 'zh-CN' });
        const entry = createNativeChannelPluginEntry(channel, {} as any);
        entry.channelPlugin.gateway!.loginWithQrStart = async () => ({ qrDataUrl: 'https://example.org/qr' });
        app.plugins = [entry];
        const tool = new LoginChannelTool(app);
        const result = { updateResultObject: jest.fn<(state: object) => void>() };
        await expect((tool as any).run({ channelId: 'feishu', accountId: 'default' }, result)).rejects.toThrow(
            '二维码已过期'
        );
        const state = result.updateResultObject.mock.lastCall?.[0];
        expect(state).toMatchObject({ phase: 'error', error: expect.stringContaining('二维码已过期') });
        setRuntimeLocale('en-US');
        const lookup = jest.spyOn(app, 'findChannelPlugin');
        // 兼容已写入插件错误码的历史记录。
        const call = { result_object: { ...state, errorCode: 'feishu:qr-timeout' } } as Parameters<
            typeof tool.renderToolCall
        >[0];
        expect(await tool.renderToolCall(call)).toContain('二维码已过期');
        expect(tool.renderToolCallCli(call, 80)?.join('')).toContain('二维码已过期');
        expect(lookup).not.toHaveBeenCalled();
        expect(state).not.toHaveProperty('errorCode');
        app.plugins = [];
        expect(await tool.renderToolCall(call)).toContain('二维码已过期');
    } finally {
        setRuntimeLocale(previousLocale);
    }
});
