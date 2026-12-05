import { expect, jest, test } from '@jest/globals';
import { NotificationManager } from '../../../main/utils/notificationmgr.js';
import { ChannelMgrApplication, resolveChannelDisplayName } from '../../../main/applications/channelmgr/app.js';
import { WechatChannel } from '../../../../resources/plugins/weixin/wechat.mjs';
import type { ChannelAccountStatus } from '../../../main/applications/channelmgr/types.js';
import { getRuntimeLocale, setRuntimeLocale } from '../../../locale/index.js';

test('reads cached account statuses in the current locale and preserves plugin messages', async () => {
    const app = Object.create(ChannelMgrApplication.prototype);
    app.channelStates = new Map([
        ['weixin:one', { status: { online: false } }],
        [
            'feishu:two',
            { status: { online: false, statusText: 'channel.status.retryIn', statusParams: { seconds: 7 } } }
        ],
        ['custom:three', { status: { online: false, statusText: 'Provider detail' } }],
        ['custom:four', { status: { online: false, statusText: 'channel.status.providerSpecific' } }]
    ]);
    const channel = new WechatChannel();
    channel.loadAccounts = () => ({ one: { token: 'test' } });
    channel._post = jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce({ msgs: [] })
        .mockRejectedValue(Object.assign(new Error(), { name: 'AbortError' }));
    channel.setChannelRuntimeContext({
        setStatus: (status: ChannelAccountStatus, accountId: string) =>
            app.channelStates.set('weixin:' + accountId, { status })
    });
    await channel.start({ accountId: 'one' });

    const previous = getRuntimeLocale();
    try {
        for (const [locale, connected, retry] of [
            ['en-US', 'Connected', 'Disconnected. Reconnecting in 7 s.'],
            ['zh-CN', '已连接', '连接断开，7s 后重连']
        ]) {
            setRuntimeLocale(locale);
            expect(app.getChannelStates().map((s: { status: { statusText: string } }) => s.status.statusText)).toEqual([
                connected,
                retry,
                'Provider detail',
                'channel.status.providerSpecific'
            ]);
        }
    } finally {
        setRuntimeLocale(previous);
    }
});

test('the ready notification uses the localized provider name and the original account name', async () => {
    const app = Object.create(ChannelMgrApplication.prototype);
    app.channelStates = new Map();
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
            ['custom-channel', 'Custom channel', 'Custom channel']
        ]) {
            const accountName = '我的助手';
            await app.startChannelPlugin({
                id,
                channelPlugin: {
                    id,
                    meta: { label },
                    config: { listAccountIds: () => ['id-1'], resolveAccount: () => ({ accountName }) },
                    gateway: { startAccount: async () => {} }
                }
            });
            expect(notification).toHaveBeenLastCalledWith(
                expect.any(String),
                expect.any(String),
                expected + ' ' + accountName + ' ready'
            );
        }
        setRuntimeLocale('zh-CN');
        expect(resolveChannelDisplayName('weixin')).toBe('微信');
        expect(resolveChannelDisplayName('feishu')).toBe('飞书');
        expect(app.getChannelStates().map((state: { label: string }) => state.label)).toEqual([
            '微信',
            '飞书',
            'Custom channel'
        ]);
    } finally {
        setRuntimeLocale(previous);
        notification.mockRestore();
    }
});
