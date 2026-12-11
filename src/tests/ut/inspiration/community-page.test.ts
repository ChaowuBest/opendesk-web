import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

const launch = jest.fn<(...args: any[]) => Promise<void>>();
jest.unstable_mockModule('../../../main/applications/inspiration/renderer/launch.js', () => ({
    launchInspiration: launch
}));

const localized = (value: string) => ({ 'zh-CN': value, 'en-US': value });
const makeCase = (id: string, category: string, title: string) => ({
    schemaVersion: 1,
    id,
    version: 1,
    category,
    // 真实数据经主进程 schema 解析后必带 languages（缺省兜底 zh-CN），工厂模拟同一数据流
    languages: ['zh-CN'],
    title: localized(title),
    description: localized(`Description ${title}`),
    author: { name: 'OpenDesk' },
    previewEntries: [
        {
            type: 'file',
            path: 'assets/preview.html',
            title: localized('Preview'),
            description: localized('Sample preview')
        }
    ],
    recipe: { prompt: localized(`Make ${title}`), agentRef: null, skills: [] },
    inputs: [
        { id: 'source', type: 'file', label: localized('Source'), required: true, samplePath: 'assets/sample.csv' }
    ],
    outputs: [{ path: 'report.html', type: 'html' }]
});
const makeEntry = (id: string, category: string, title: string) => ({
    id,
    version: 1,
    title: localized(title),
    description: localized(`Description ${title}`),
    category,
    languages: ['zh-CN'],
    downloadUrl: `https://gitcode.com/openharmony-robot/OpenDesk/releases/download/inspiration/${id}-v1.zip`,
    sha256: 'a'.repeat(64)
});
let dom: any;
let page: any;
let store: Map<string, string>;
let downloadsListener: ((states: any[]) => void) | null;
let channelsListener: (() => void) | null;
let resetChannelId: () => void;
const settle = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
};
const click = (selector: string) =>
    page.querySelector(selector).dispatchEvent(new dom.Event('click', { bubbles: true }));

beforeAll(async () => {
    dom = parseHTML('<!doctype html><html><body></body></html>').window;
    Object.assign(globalThis, {
        window: dom,
        document: dom.document,
        HTMLElement: dom.HTMLElement,
        CustomEvent: dom.CustomEvent,
        Event: dom.Event,
        customElements: dom.customElements
    });
    resetChannelId = (await import('../../../main/applications/inspiration/renderer/page.js'))
        .resetInspirationSessionChannelId;
});

beforeEach(() => {
    store = new Map();
    downloadsListener = null;
    channelsListener = null;
    resetChannelId();
    Object.assign(globalThis, {
        localStorage: {
            getItem: (key: string) => store.get(key) ?? null,
            setItem: (key: string, value: string) => store.set(key, value)
        }
    });
    dom.settingAPI = { loadSettingObject: async () => ({ locale: 'en-US' }), onSettingChanged: () => () => {} };
    dom.inspirationAPI = {
        listCases: async () => [makeCase('report', 'analysis', 'Weekly report')],
        getPreview: async () => ({ type: 'html-live', url: 'inspiration-preview://report/assets/preview.html' }),
        markCaseViewed: async () => undefined,
        listTargets: async () => [],
        getCommunityCatalog: async () => [makeEntry('community-weekly', 'analysis', 'Community weekly')],
        refreshCommunityCatalog: async () => [],
        downloadCase: jest.fn<any>().mockResolvedValue({ caseId: 'community-weekly' }),
        listCommunityDownloads: async () => [],
        onDownloadsChanged: (listener: (states: any[]) => void) => {
            downloadsListener = listener;
            return () => {
                downloadsListener = null;
            };
        }
    };
    launch.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
    page?.remove();
});

async function mount() {
    page = document.createElement('inspiration-page');
    document.body.append(page);
    await settle();
}

test('renders uninstalled community cases with a download action', async () => {
    await mount();
    expect(typeof downloadsListener).toBe('function');
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(2);
    const card = page.querySelector('[data-case-id="community-weekly"]');
    expect(card).not.toBeNull();
    expect(card.querySelector('[data-community-download="community-weekly"]')).not.toBeNull();
    click('[data-community-download="community-weekly"]');
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'community-weekly', sha256: 'a'.repeat(64) }),
        'official'
    );
});

test('reflects download progress from the snapshot, live pushes and install completion', async () => {
    dom.inspirationAPI.listCommunityDownloads = async () => [
        { caseId: 'community-weekly', status: 'downloading', receivedBytes: 524288, totalBytes: 1048576, error: '' }
    ];
    await mount();
    const state = page.querySelector('[data-community-state="community-weekly"]');
    expect(state).not.toBeNull();
    expect(state.textContent).toContain('50%');
    downloadsListener([
        { caseId: 'community-weekly', status: 'failed', receivedBytes: 0, totalBytes: null, error: 'boom' }
    ]);
    expect(page.querySelector('[data-community-state="community-weekly"]')).toBeNull();
    expect(page.textContent).toContain('Download failed. Please retry.');
    expect(page.querySelector('[data-community-download="community-weekly"]')).not.toBeNull();
    dom.inspirationAPI.listCases = async () => [
        makeCase('report', 'analysis', 'Weekly report'),
        makeCase('community-weekly', 'analysis', 'Community weekly')
    ];
    downloadsListener([
        { caseId: 'community-weekly', status: 'done', receivedBytes: 1048576, totalBytes: 1048576, error: '' }
    ]);
    await settle();
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(2);
    expect(page.querySelector('[data-community-download]')).toBeNull();
});

test('opens a community detail with download action but no recipe or preview', async () => {
    await mount();
    click('[data-community-open="community-weekly"]');
    expect(page.textContent).toContain('Community weekly');
    expect(page.querySelector('[data-prompt]')).toBeNull();
    expect(page.querySelector('[data-preview-stage]')).toBeNull();
    expect(page.querySelector('[data-community-download="community-weekly"]')).not.toBeNull();
    downloadsListener([
        { caseId: 'community-weekly', status: 'failed', receivedBytes: 0, totalBytes: null, error: 'boom' }
    ]);
    expect(page.textContent).toContain('Download failed. Please retry.');
    expect(page.querySelector('[data-community-download="community-weekly"]')).not.toBeNull();
    click('[data-back]');
    expect(page.querySelector('[data-cards]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly"]')).not.toBeNull();
});

test('auto-downloads the community case silently when entering its detail page', async () => {
    await mount();
    click('[data-community-open="community-weekly"]');
    // 进入详情页即静默触发下载，无需手动点击下载按钮；
    // 渠道列表为空（旧环境/拉取失败）时按官方来源归属
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'community-weekly', sha256: 'a'.repeat(64) }),
        'official'
    );
});

test('does not auto-download while browsing the list or an installed case detail', async () => {
    await mount();
    // 仅停留在列表页不触发任何下载
    expect(dom.inspirationAPI.downloadCase).not.toHaveBeenCalled();
    // 已安装案例详情页也不触发社区下载
    click('[data-open="report"]');
    expect(dom.inspirationAPI.downloadCase).not.toHaveBeenCalled();
});

test('re-entering a community detail while downloading does not trigger a second download', async () => {
    await mount();
    click('[data-community-open="community-weekly"]');
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledTimes(1);
    // 推送下载中状态后返回再进入：不重复触发
    downloadsListener([
        { caseId: 'community-weekly', status: 'downloading', receivedBytes: 0, totalBytes: 1048576, error: '' }
    ]);
    click('[data-back]');
    click('[data-community-open="community-weekly"]');
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledTimes(1);
});

test('re-entering a community detail after a failed auto download retries automatically', async () => {
    await mount();
    click('[data-community-open="community-weekly"]');
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledTimes(1);
    downloadsListener([
        { caseId: 'community-weekly', status: 'failed', receivedBytes: 0, totalBytes: null, error: 'boom' }
    ]);
    click('[data-back]');
    click('[data-community-open="community-weekly"]');
    // 失败后再次进入详情页自动重试
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledTimes(2);
});

test('switches to the installed case detail once the download finishes', async () => {
    await mount();
    click('[data-community-open="community-weekly"]');
    dom.inspirationAPI.listCases = jest
        .fn<any>()
        .mockResolvedValue([
            makeCase('report', 'analysis', 'Weekly report'),
            makeCase('community-weekly', 'analysis', 'Community weekly')
        ]);
    downloadsListener([
        { caseId: 'community-weekly', status: 'done', receivedBytes: 1048576, totalBytes: 1048576, error: '' }
    ]);
    await settle();
    expect(page.querySelector('[data-prompt]')).not.toBeNull();
    expect(page.textContent).toContain('Make Community weekly');
    expect(dom.inspirationAPI.listCases).toHaveBeenCalled();
});

test('filters community cards by category and search', async () => {
    await mount();
    click('[data-category="productivity"]');
    expect(page.querySelector('[data-case-id="community-weekly"]')).toBeNull();
    expect(page.querySelector('[data-case-id="report"]')).toBeNull();
    expect(page.textContent).toContain('No matching inspirations');
    click('[data-category="all"]');
    const search = page.querySelector('[data-search]');
    search.value = 'Community weekly';
    search.dispatchEvent(new dom.Event('input', { bubbles: true }));
    expect(page.querySelector('[data-case-id="community-weekly"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="report"]')).toBeNull();
});

test('keeps builtin cases working when the community catalog is unavailable', async () => {
    dom.inspirationAPI.getCommunityCatalog = async () => {
        throw Object.assign(new Error('community unavailable'), { code: 'communityUnavailable' });
    };
    dom.inspirationAPI.listCommunityDownloads = async () => {
        throw new Error('community unavailable');
    };
    await mount();
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(1);
    expect(page.querySelector('[data-community-download]')).toBeNull();
});

const makeChannel = (id: string, name: string, isEnabled = true) => ({
    id,
    name,
    url: `https://example.com/${id}/catalog.json`,
    isEnabled,
    isDefault: id === 'official'
});

/** 安装渠道管理桥：listInspirationChannels 返回给定列表，channelsChanged 订阅登记到 channelsListener */
const useChannels = (channels: any[]) => {
    dom.applicationRegistryAPI = {
        callMainWorld: async (_bundleName: string, methodName: string) =>
            methodName === 'listInspirationChannels' ? channels : undefined,
        subscribeEvent: async (_bundleName: string, _eventName: string, listener: () => void) => {
            channelsListener = listener;
            return () => {
                channelsListener = null;
            };
        }
    };
};

test('renders source tabs for multiple enabled channels and routes catalog loading', async () => {
    const catalog = jest.fn(async (channelId?: string) =>
        channelId === 'channel-1'
            ? [makeEntry('community-extra', 'analysis', 'Community extra')]
            : [makeEntry('community-weekly', 'analysis', 'Community weekly')]
    );
    dom.inspirationAPI.getCommunityCatalog = catalog;
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community')]);
    await mount();
    // 初载默认按第一个启用来源（官方）加载
    expect(catalog).toHaveBeenCalledWith('official');
    const tabs = page.querySelectorAll('.inspiration-channels button');
    // 渠道页签 + 固定排在最后的「已安装」页签
    expect(tabs).toHaveLength(3);
    expect(page.querySelector('.inspiration-channels').getAttribute('aria-label')).toBe('Inspiration sources');
    expect(page.querySelector('[data-channel="official"]').classList.contains('active')).toBe(true);
    expect(page.querySelector('[data-case-id="community-weekly"]')).not.toBeNull();
    // 切换页签：按新渠道路由清单，页签高亮与卡片同步刷新
    click('[data-channel="channel-1"]');
    await settle();
    expect(catalog).toHaveBeenCalledWith('channel-1');
    expect(page.querySelector('[data-channel="channel-1"]').classList.contains('active')).toBe(true);
    expect(page.querySelector('[data-case-id="community-extra"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly"]')).toBeNull();
});

test('renders the installed tab alongside a single official source', async () => {
    useChannels([makeChannel('official', 'Official community')]);
    await mount();
    // 只要有启用来源就显示页签栏：单官方来源时为「官方 | 已安装」两枚
    const tabs = page.querySelectorAll('.inspiration-channels button');
    expect(tabs).toHaveLength(2);
    expect(page.querySelector('[data-channel="official"]').classList.contains('active')).toBe(true);
    expect(page.querySelector('[data-channel="installed"]')).not.toBeNull();
});

test('keeps only the installed tab active with all sources disabled', async () => {
    dom.inspirationAPI.listCases = async () => [
        makeCase('report', 'analysis', 'Weekly report'),
        { ...makeCase('community-extra', 'analysis', 'Community extra'), installedChannelId: 'channel-1' }
    ];
    // 所有来源都被禁用：仅剩「已安装」页签并默认停留，全量展示不按归属过滤；
    // 已禁用来源的社区清单不再叠加（与已安装页签的纯库视图语义一致）
    useChannels([makeChannel('official', 'Official community', false)]);
    await mount();
    const tabs = page.querySelectorAll('.inspiration-channels button');
    expect(tabs).toHaveLength(1);
    expect(page.querySelector('[data-channel="installed"]').classList.contains('active')).toBe(true);
    expect(page.querySelector('[data-case-id="report"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-extra"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly"]')).toBeNull();
    page.remove();
    // registry 桥缺失（旧渲染环境）：渠道列表保持空，维持无页签的完整库视图（含社区清单叠加）
    dom.applicationRegistryAPI = undefined;
    await mount();
    expect(page.querySelector('.inspiration-channels')).toBeNull();
    expect(page.querySelector('[data-case-id="report"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-extra"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly"]')).not.toBeNull();
});

test('falls back to the first enabled channel when the active one gets disabled', async () => {
    const catalog = jest.fn(async (channelId?: string) =>
        channelId === 'channel-1'
            ? [makeEntry('community-extra', 'analysis', 'Community extra')]
            : [makeEntry('community-weekly', 'analysis', 'Community weekly')]
    );
    dom.inspirationAPI.getCommunityCatalog = catalog;
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community')]);
    await mount();
    click('[data-channel="channel-1"]');
    await settle();
    expect(page.querySelector('[data-case-id="community-extra"]')).not.toBeNull();
    // 设置界面禁用当前来源：channelsChanged 推送后页签栏仍保留「官方 | 已安装」，并回落官方清单
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community', false)]);
    channelsListener?.();
    await settle();
    const tabs = page.querySelectorAll('.inspiration-channels button');
    expect(tabs).toHaveLength(2);
    expect(page.querySelector('[data-channel="official"]').classList.contains('active')).toBe(true);
    expect(page.querySelector('[data-case-id="community-weekly"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-extra"]')).toBeNull();
});

test('keeps the selected channel across page remounts within the session', async () => {
    const catalog = jest.fn(async (channelId?: string) =>
        channelId === 'channel-1'
            ? [makeEntry('community-extra', 'analysis', 'Community extra')]
            : [makeEntry('community-weekly', 'analysis', 'Community weekly')]
    );
    dom.inspirationAPI.getCommunityCatalog = catalog;
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community')]);
    await mount();
    click('[data-channel="channel-1"]');
    await settle();
    // 元素销毁后挂载全新实例：模块级会话选择保持，仍按所选来源加载
    page.remove();
    await mount();
    expect(catalog).toHaveBeenLastCalledWith('channel-1');
    expect(page.querySelector('[data-channel="channel-1"]').classList.contains('active')).toBe(true);
    expect(page.querySelector('[data-case-id="community-extra"]')).not.toBeNull();
});

test('shows only cases installed from the active channel', async () => {
    const catalog = jest.fn(async (channelId?: string) =>
        channelId === 'channel-1'
            ? [makeEntry('community-extra', 'analysis', 'Community extra')]
            : [makeEntry('community-weekly', 'analysis', 'Community weekly')]
    );
    dom.inspirationAPI.getCommunityCatalog = catalog;
    // report 为无渠道记录的历史案例（按官方兜底）；community-weekly 从官方渠道安装；community-extra 从 channel-1 安装
    dom.inspirationAPI.listCases = async () => [
        makeCase('report', 'analysis', 'Weekly report'),
        { ...makeCase('community-weekly', 'analysis', 'Community weekly'), installedChannelId: 'official' },
        { ...makeCase('community-extra', 'analysis', 'Community extra'), installedChannelId: 'channel-1' }
    ];
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community')]);
    await mount();
    // 官方页签：官方案例 + 无渠道记录的历史案例；跨渠道安装的案例不在此页签出现
    expect(page.querySelector('[data-case-id="report"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-extra"]')).toBeNull();
    click('[data-channel="channel-1"]');
    await settle();
    // channel-1 页签：只显示从该渠道安装的案例，官方渠道的案例不可见
    expect(page.querySelector('[data-case-id="community-extra"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="report"]')).toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly"]')).toBeNull();
});

test('shows cases from removed channels only in the installed tab', async () => {
    // community-extra 安装自 channel-gone，但该来源已被用户删除（不在渠道列表里）
    dom.inspirationAPI.listCases = async () => [
        makeCase('report', 'analysis', 'Weekly report'),
        { ...makeCase('community-extra', 'analysis', 'Community extra'), installedChannelId: 'channel-gone' }
    ];
    useChannels([makeChannel('official', 'Official community')]);
    await mount();
    // 渠道页签严格按归属隔离：悬空归属案例不在官方页签出现
    expect(page.querySelector('[data-case-id="report"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-extra"]')).toBeNull();
    click('[data-channel="installed"]');
    await settle();
    // 悬空归属案例只保留在「已安装」页签，不会在所有页签里彻底消失
    expect(page.querySelector('[data-case-id="report"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-extra"]')).not.toBeNull();
});

test('keeps cases from disabled channels only in the installed tab', async () => {
    // community-extra 安装自 channel-1，该来源被临时禁用（页签不可达但渠道仍存在）
    dom.inspirationAPI.listCases = async () => [
        makeCase('report', 'analysis', 'Weekly report'),
        { ...makeCase('community-extra', 'analysis', 'Community extra'), installedChannelId: 'channel-1' }
    ];
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community', false)]);
    await mount();
    // 禁用期间归属渠道不可达：官方页签不兜底展示，渠道页签保持纯隔离
    expect(page.querySelector('[data-case-id="report"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-extra"]')).toBeNull();
    click('[data-channel="installed"]');
    await settle();
    expect(page.querySelector('[data-case-id="community-extra"]')).not.toBeNull();
});

test('renders an installed tab listing every installed case across channels', async () => {
    const catalog = jest.fn(async (channelId?: string) =>
        channelId === 'channel-1'
            ? [makeEntry('community-extra', 'analysis', 'Community extra')]
            : [makeEntry('community-weekly', 'analysis', 'Community weekly')]
    );
    dom.inspirationAPI.getCommunityCatalog = catalog;
    // report 为内置/历史案例；community-weekly 从官方安装；community-extra 从 channel-1 安装
    dom.inspirationAPI.listCases = async () => [
        makeCase('report', 'analysis', 'Weekly report'),
        { ...makeCase('community-weekly', 'analysis', 'Community weekly'), installedChannelId: 'official' },
        { ...makeCase('community-extra', 'analysis', 'Community extra'), installedChannelId: 'channel-1' }
    ];
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community')]);
    await mount();
    click('[data-channel="installed"]');
    await settle();
    // 已安装页签是全局库视图：各渠道的已安装案例都可见，不按归属过滤，也不叠加未安装社区条目
    expect(page.querySelector('[data-channel="installed"]').classList.contains('active')).toBe(true);
    expect(page.querySelector('[data-case-id="report"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-extra"]')).not.toBeNull();
    expect(page.querySelector('[data-community-download]')).toBeNull();
    expect(page.querySelector('.inspiration-count').textContent).toBe('3 curated cases');
    // 页签带已装计数；不按哨兵 id 拉清单
    expect(page.querySelector('[data-channel="installed"] .inspiration-channel-count').textContent).toBe('3');
    expect(catalog).not.toHaveBeenCalledWith('installed');
});

test('keeps the installed tab selected across page remounts', async () => {
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community')]);
    await mount();
    click('[data-channel="installed"]');
    await settle();
    page.remove();
    await mount();
    // 模块级会话选择保持：重建后仍停留在已安装页签
    expect(page.querySelector('[data-channel="installed"]').classList.contains('active')).toBe(true);
    expect(page.querySelector('[data-case-id="report"]')).not.toBeNull();
});

test('stays on the installed tab when channels change underneath', async () => {
    const channels = [
        makeChannel('official', 'Official community'),
        makeChannel('channel-1', 'Team community'),
        makeChannel('channel-2', 'Legacy community')
    ];
    useChannels(channels);
    await mount();
    click('[data-channel="installed"]');
    await settle();
    // 删除未停留的来源：已安装页签选择保持，不回落到渠道页签
    channels.splice(
        channels.findIndex((channel) => channel.id === 'channel-2'),
        1
    );
    channelsListener?.();
    await settle();
    expect(page.querySelector('[data-channel="installed"]').classList.contains('active')).toBe(true);
    expect(page.querySelector('[data-case-id="report"]')).not.toBeNull();
});

test('downloads carry the active channel id', async () => {
    dom.inspirationAPI.getCommunityCatalog = async (channelId?: string) =>
        channelId === 'channel-1'
            ? [makeEntry('community-extra', 'analysis', 'Community extra')]
            : [makeEntry('community-weekly', 'analysis', 'Community weekly')];
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community')]);
    await mount();
    click('[data-channel="channel-1"]');
    await settle();
    click('[data-community-download="community-extra"]');
    // 下载请求带上当前页签渠道：安装后归属该渠道页签
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'community-extra' }),
        'channel-1'
    );
});

test('escapes channel names and urls in the source tabs', async () => {
    useChannels([
        makeChannel('official', 'Official community'),
        {
            id: 'evil',
            name: '<img src=x onerror=alert(1)>',
            url: 'https://example.com/evil<script>',
            isEnabled: true,
            isDefault: false
        }
    ]);
    await mount();
    const tab = page.querySelector('[data-channel="evil"]');
    expect(tab).not.toBeNull();
    // 名称走实体转义：不会真的创建 img 元素，也不会挂上内联事件
    expect(page.querySelector('.inspiration-channels img')).toBeNull();
    expect(page.querySelector('[onerror]')).toBeNull();
    expect(tab.textContent).toBe('<img src=x onerror=alert(1)>');
    // 地址只进 title 属性值：引号边界内即使序列化保留 '<' 也无法逃逸
    expect(tab.getAttribute('title')).toBe('https://example.com/evil<script>');
});

test('renders an update action beside the installed case when the catalog version is newer', async () => {
    dom.inspirationAPI.listCases = async () => [
        makeCase('report', 'analysis', 'Weekly report'),
        { ...makeCase('community-weekly', 'analysis', 'Community weekly'), installedChannelId: 'official' }
    ];
    dom.inspirationAPI.getCommunityCatalog = async () => [
        { ...makeEntry('community-weekly', 'analysis', 'Community weekly'), version: 2 }
    ];
    useChannels([makeChannel('official', 'Official community')]);
    await mount();
    // 已装本地条目与清单可更新条目同时显示：案例卡片 + 社区卡片各一张
    expect(page.querySelectorAll('[data-case-id="community-weekly"]')).toHaveLength(2);
    // 计数把可更新条目算进去：2 个案例 + 1 个待更新
    expect(page.querySelector('.inspiration-count').textContent).toBe('3 curated cases');
    const update = page.querySelector('[data-community-download="community-weekly"]');
    expect(update).not.toBeNull();
    // 手动更新：按钮文案区别于「下载案例」，点击才发起下载
    expect(update.textContent).toContain('Update');
    click('[data-community-download="community-weekly"]');
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'community-weekly', version: 2 }),
        'official'
    );
});

test('hides community entries that the download gate would reject', async () => {
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community')]);
    // community-weekly 已从 channel-1 安装且与官方清单同版本；官方页签只挂这一条清单
    dom.inspirationAPI.listCases = async () => [
        { ...makeCase('community-weekly', 'analysis', 'Community weekly'), installedChannelId: 'channel-1' }
    ];
    dom.inspirationAPI.getCommunityCatalog = async (channelId?: string) =>
        channelId === 'official' ? [makeEntry('community-weekly', 'analysis', 'Community weekly')] : [];
    await mount();
    // 跨渠道安装的案例不在官方页签展示，也不显示一个注定被主进程闸门拒绝的下载按钮
    expect(page.querySelector('[data-case-id="community-weekly"]')).toBeNull();
    expect(page.querySelector('[data-community-download="community-weekly"]')).toBeNull();
});

test('shows the installed version with a manual update action in the community detail', async () => {
    dom.inspirationAPI.listCases = async () => [
        makeCase('report', 'analysis', 'Weekly report'),
        { ...makeCase('community-weekly', 'analysis', 'Community weekly'), installedChannelId: 'official' }
    ];
    dom.inspirationAPI.getCommunityCatalog = async () => [
        { ...makeEntry('community-weekly', 'analysis', 'Community weekly'), version: 2 }
    ];
    await mount();
    // 社区卡片（可更新）点开进社区详情，不会误开同 id 已装案例的详情
    click('[data-community-open="community-weekly"]');
    // 可更新条目不自动下载，等用户点更新按钮
    expect(dom.inspirationAPI.downloadCase).not.toHaveBeenCalled();
    // 详情页显示本地已装版本，不显示清单版本
    expect(page.textContent).toContain('Version 1');
    expect(page.textContent).not.toContain('Version 2');
    const update = page.querySelector('[data-community-download="community-weekly"]');
    expect(update).not.toBeNull();
    expect(update.textContent).toContain('Update');
    click('[data-community-download="community-weekly"]');
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'community-weekly', version: 2 }),
        'official'
    );
});
