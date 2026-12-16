import { expect, jest, test } from '@jest/globals';
import { createNativeChannelPluginEntry } from '../../../main/applications/channelmgr/native-channel.js';
import { LoginChannelTool } from '../../../main/applications/channelmgr/tools.js';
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

test('飞书插件按运行时语言生成凭证和扫码错误文案', async () => {
    const channel = new FeishuChannel();
    channel.setChannelRuntimeContext({ locale: 'fr-FR' });
    await expect(channel.loginAccountWithParams({})).rejects.toMatchObject({
        message: 'feishu: App ID et App Secret sont obligatoires.'
    });
    channel._qrSessions = { demo: { device_code: 'demo', interval: 0.001 } };
    channel._feishuAuthPoll = async () => ({ error: 'expired_token' });
    await expect(channel.loginAccountWithQrWait({ sessionKey: 'demo' })).rejects.toMatchObject({
        message: 'feishu: Le délai de scan est écoulé. Le code QR a expiré.'
    });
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
