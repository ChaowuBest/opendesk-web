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
    recipe: { prompt: localized(`Make ${title}`), skills: [] },
    inputs: [
        { id: 'source', type: 'file', label: localized('Source'), required: true, samplePath: 'assets/sample.csv' }
    ],
    outputs: ['report.html']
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
let resetLanguageFilter: () => void = () => {};
let downloadsListener: ((states: any[]) => void) | null;
let channelsListener: (() => void) | null;
let pluginsListener: (() => void) | null;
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
    ({ resetInspirationSessionLanguageFilter: resetLanguageFilter } =
        await import('../../../main/applications/inspiration/renderer/page.js'));
});

beforeEach(() => {
    resetLanguageFilter();
    store = new Map();
    // 与语言筛选无关的用例预设“全部语言”，避免默认“仅当前语言”档位干扰卡片可见性
    store.set('opendesk-inspiration-language-filter', 'all');
    downloadsListener = null;
    channelsListener = null;
    pluginsListener = null;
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

test('shows a featured case for the active category without removing it from the grid', async () => {
    dom.inspirationAPI.getCommunityCatalog = async () => [
        { ...makeEntry('gallery', 'image', 'Image gallery'), thumbnail: 'data:image/png;base64,AA' }
    ];
    await mount();
    expect(page.querySelector('.inspiration-featured h2')?.textContent).toBe('Image gallery');
    expect(page.querySelectorAll('[data-cards] [data-case-id]')).toHaveLength(2);

    click('[data-category="analysis"]');
    expect(page.querySelector('[data-category="analysis"]').getAttribute('aria-pressed')).toBe('true');
    expect(page.querySelector('.inspiration-featured h2')?.textContent).toBe('Weekly report');
    expect(page.querySelectorAll('[data-cards] [data-case-id]')).toHaveLength(1);

    expect(page.querySelector('[data-category="favorites"]').hasAttribute('hidden')).toBe(true);

    click('[data-category="image"]');
    click('.inspiration-featured [data-community-open="gallery"]');
    expect(page.querySelector('.inspiration-detail h1')?.textContent).toBe('Image gallery');
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalled();
});

test('renders community cards without download actions (download moves to the detail page)', async () => {
    await mount();
    expect(typeof downloadsListener).toBe('function');
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(2);
    const card = page.querySelector('[data-case-id="community-weekly"]');
    expect(card).not.toBeNull();
    // 首页卡片不再展示下载按钮：下载入口收敛到详情页（进入详情自动触发）
    expect(card.querySelector('[data-community-download="community-weekly"]')).toBeNull();
    expect(dom.inspirationAPI.downloadCase).not.toHaveBeenCalled();
});

test('reflects download progress from the snapshot, live pushes and install completion in the detail page', async () => {
    // 清单条目带主进程预取的缩略图：下载安装后首页卡片封面仍应关联同一缩略图
    dom.inspirationAPI.getCommunityCatalog = async () => [
        { ...makeEntry('community-weekly', 'analysis', 'Community weekly'), thumbnail: 'data:image/png;base64,AA' }
    ];
    dom.inspirationAPI.listCommunityDownloads = async () => [
        { caseId: 'community-weekly', status: 'downloading', receivedBytes: 524288, totalBytes: 1048576, error: '' }
    ];
    await mount();
    click('[data-community-open="community-weekly"]');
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
    // 安装完成后详情切换到已装案例（带可编辑配方）
    expect(page.querySelector('[data-prompt]')).not.toBeNull();
    click('[data-back]');
    // 安装完成后卡片切到已装案例：封面仍继承清单缩略图，而不是回落到默认封面
    const cover = page.querySelector('[data-case-id="community-weekly"] .inspiration-cover-image');
    expect(cover).not.toBeNull();
    expect(cover.getAttribute('src')).toBe('data:image/png;base64,AA');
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

test('hides empty categories and falls back to all when the search excludes the selected category', async () => {
    dom.inspirationAPI.getCommunityCatalog = async () => [makeEntry('community-weekly', 'website', 'Community weekly')];
    await mount();
    expect(page.querySelector('[data-category="productivity"]').hasAttribute('hidden')).toBe(true);
    click('[data-category="analysis"]');
    const search = page.querySelector('[data-search]');
    search.value = 'Community weekly';
    search.dispatchEvent(new dom.Event('input', { bubbles: true }));
    expect(page.querySelector('[data-category="analysis"]').hasAttribute('hidden')).toBe(true);
    expect(page.querySelector('[data-category="all"]').getAttribute('aria-pressed')).toBe('true');
    expect(page.querySelector('[data-case-id="community-weekly"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="report"]')).toBeNull();

    search.value = 'No such case';
    search.dispatchEvent(new dom.Event('input', { bubbles: true }));
    expect(page.querySelectorAll('[data-category]:not([hidden])')).toHaveLength(1);
    expect(page.querySelector('.inspiration-empty')).not.toBeNull();
});

test('keeps language controls beside the tabs and restores categories when all languages are enabled', async () => {
    dom.inspirationAPI.getCommunityCatalog = async () => [
        { ...makeEntry('english-gallery', 'image', 'Gallery'), languages: ['en-US'] }
    ];
    await mount();
    const rows = page.querySelector('.inspiration-toolbar');
    expect(rows.querySelector('[data-category="all"]')).not.toBeNull();
    expect(rows.querySelector('[data-language-mode="current"]')).not.toBeNull();
    expect(rows.querySelector('[data-search]')).toBeNull();
    click('[data-category="analysis"]');
    click('[data-language-mode="current"]');
    expect(page.querySelector('[data-category="analysis"]').hasAttribute('hidden')).toBe(true);
    expect(page.querySelector('[data-category="all"]').getAttribute('aria-pressed')).toBe('true');
    expect(page.querySelector('[data-case-id="english-gallery"]')).not.toBeNull();
    click('[data-language-mode="all"]');
    expect(page.querySelector('[data-category="analysis"]').hasAttribute('hidden')).toBe(false);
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
        subscribeEvent: async (bundleName: string, eventName: string, listener: () => void) => {
            if (bundleName === 'inspiration' && eventName === 'channelsChanged') {
                channelsListener = listener;
                return () => {
                    channelsListener = null;
                };
            }
            if (bundleName === 'pluginmgr' && eventName === 'pluginsChanged') {
                pluginsListener = listener;
                return () => {
                    pluginsListener = null;
                };
            }
            return undefined;
        }
    };
};

test('aggregates community cases from every enabled channel into one catalog', async () => {
    const catalog = jest.fn(async (channelId?: string) =>
        channelId === 'channel-1'
            ? [makeEntry('community-extra', 'analysis', 'Community extra')]
            : [makeEntry('community-weekly', 'analysis', 'Community weekly')]
    );
    dom.inspirationAPI.getCommunityCatalog = catalog;
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community')]);
    await mount();
    // 所有启用来源的条目聚合进同一份目录：不再渲染来源页签，也不渲染「已安装」页签
    expect(catalog).toHaveBeenCalledWith('official');
    expect(catalog).toHaveBeenCalledWith('channel-1');
    expect(page.querySelector('.inspiration-channels')).toBeNull();
    expect(page.querySelector('[data-channel]')).toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-extra"]')).not.toBeNull();
});

test('drops catalog entries from channels removed or disabled at runtime', async () => {
    const catalog = jest.fn(async (channelId?: string) =>
        channelId === 'channel-1'
            ? [makeEntry('community-extra', 'analysis', 'Community extra')]
            : [makeEntry('community-weekly', 'analysis', 'Community weekly')]
    );
    dom.inspirationAPI.getCommunityCatalog = catalog;
    const channels = [makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community')];
    useChannels(channels);
    await mount();
    expect(page.querySelector('[data-case-id="community-extra"]')).not.toBeNull();
    // 来源被删除：channelsChanged 推送后其条目从聚合目录消失，其余来源不受影响
    channels.splice(1, 1);
    channelsListener?.();
    await settle();
    expect(page.querySelector('[data-case-id="community-weekly"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-extra"]')).toBeNull();
    // 来源被禁用同理
    channels.push({ ...makeChannel('channel-1', 'Team community'), isEnabled: false });
    channelsListener?.();
    await settle();
    expect(page.querySelector('[data-case-id="community-extra"]')).toBeNull();
});

test('shows plugin catalog cards after enabling a plugin and removes them when it is disabled', async () => {
    const pluginChannelId = 'plugin:team:examples';
    const channels = [makeChannel('official', 'Official community')];
    useChannels(channels);
    const catalog = jest.fn(async (channelId?: string) =>
        channelId === pluginChannelId
            ? [makeEntry('team-example', 'analysis', 'Team example')]
            : [makeEntry('community-weekly', 'analysis', 'Community weekly')]
    );
    dom.inspirationAPI.getCommunityCatalog = catalog;
    await mount();
    expect(page.querySelector('[data-case-id="team-example"]')).toBeNull();

    channels.push(makeChannel(pluginChannelId, 'Team community'));
    pluginsListener?.();
    await settle();
    expect(page.querySelector('[data-case-id="team-example"]')).not.toBeNull();

    channels.pop();
    pluginsListener?.();
    await settle();
    expect(page.querySelector('[data-case-id="team-example"]')).toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly"]')).not.toBeNull();

    catalog.mockClear();
    pluginsListener?.();
    await settle();
    expect(catalog).not.toHaveBeenCalled();
});

test('hides installed community cases when every channel is disabled', async () => {
    dom.inspirationAPI.listCases = async () => [
        makeCase('report', 'analysis', 'Weekly report'),
        { ...makeCase('community-extra', 'analysis', 'Community extra'), installedChannelId: 'channel-1' }
    ];
    const catalog = jest.fn(async () => [makeEntry('community-weekly', 'analysis', 'Community weekly')]);
    dom.inspirationAPI.getCommunityCatalog = catalog;
    // 所有上游来源都被禁用：本地已安装的社区案例不再露出，只保留无来源归属的内置/手动导入案例
    useChannels([makeChannel('official', 'Official community', false)]);
    await mount();
    expect(page.querySelector('[data-case-id="report"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-extra"]')).toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly"]')).toBeNull();
    expect(catalog).not.toHaveBeenCalled();
});

test('shows installed community cases only from enabled channels', async () => {
    dom.inspirationAPI.listCases = async () => [
        makeCase('report', 'analysis', 'Weekly report'),
        { ...makeCase('community-official', 'analysis', 'Official case'), installedChannelId: 'official' },
        { ...makeCase('community-team', 'analysis', 'Team case'), installedChannelId: 'channel-1' },
        { ...makeCase('manual-import', 'analysis', 'Manual import') }
    ];
    dom.inspirationAPI.getCommunityCatalog = async () => [];
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community', false)]);
    await mount();
    // 官方渠道启用：官方安装案例可见；禁用渠道的已装案例隐藏；手动导入案例始终可见
    expect(page.querySelector('[data-case-id="report"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-official"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-team"]')).toBeNull();
    expect(page.querySelector('[data-case-id="manual-import"]')).not.toBeNull();
});

test('closes a community detail when its source channel gets disabled', async () => {
    const channels = [makeChannel('official', 'Official community')];
    useChannels(channels);
    dom.inspirationAPI.getCommunityCatalog = async () => [
        makeEntry('community-weekly', 'analysis', 'Community weekly')
    ];
    await mount();
    click('[data-community-open="community-weekly"]');
    await settle();
    expect(page.querySelector('[data-community-download="community-weekly"]')).not.toBeNull();

    channels[0] = makeChannel('official', 'Official community', false);
    channelsListener?.();
    await settle();

    expect(page.querySelector('[data-community-download="community-weekly"]')).toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly"]')).toBeNull();
});

test('closes the installed case detail when its source channel gets disabled', async () => {
    dom.inspirationAPI.listCases = async () => [
        { ...makeCase('community-weekly', 'analysis', 'Community weekly'), installedChannelId: 'official' }
    ];
    const channels = [makeChannel('official', 'Official community')];
    useChannels(channels);
    await mount();
    click('[data-open="community-weekly"]');
    await settle();
    expect(page.querySelector('[data-prompt]')).not.toBeNull();

    channels[0] = makeChannel('official', 'Official community', false);
    channelsListener?.();
    await settle();

    // 禁用上游来源后详情退出并回到目录，该已安装案例不再展示
    expect(page.querySelector('[data-prompt]')).toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly"]')).toBeNull();
});

test('shows only the highest-version entry among same-named community cases', async () => {
    // 两个来源各自提供同名案例（本地化标题一致、id 不同）：融合目录只保留版本最高的一份
    dom.inspirationAPI.getCommunityCatalog = async (channelId?: string) =>
        channelId === 'channel-1'
            ? [{ ...makeEntry('community-weekly-v3', 'analysis', 'Community weekly'), version: 3 }]
            : [{ ...makeEntry('community-weekly-v1', 'analysis', 'Community weekly'), version: 1 }];
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community')]);
    await mount();
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(2);
    expect(page.querySelector('[data-case-id="community-weekly-v3"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly-v1"]')).toBeNull();
});

test('keeps same-named entries from different plugin channels side by side', async () => {
    const pluginA = 'plugin:team-a:examples';
    const pluginB = 'plugin:team-b:examples';
    dom.inspirationAPI.getCommunityCatalog = async (channelId?: string) =>
        channelId === pluginA
            ? [{ ...makeEntry('plugin-a-case', 'analysis', 'Shared case'), version: 1 }]
            : channelId === pluginB
              ? [{ ...makeEntry('plugin-b-case', 'analysis', 'Shared case'), version: 2 }]
              : [{ ...makeEntry('community-weekly', 'analysis', 'Shared case'), version: 3 }];
    useChannels([
        makeChannel('official', 'Official community'),
        makeChannel(pluginA, 'Team A'),
        makeChannel(pluginB, 'Team B')
    ]);
    await mount();
    // 插件仓库条目按「渠道 + 案例 id」独立保留：同名、不同 id、不同渠道都完整展示，互不顶替
    expect(page.querySelector('[data-case-id="plugin-a-case"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="plugin-b-case"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly"]')).not.toBeNull();
});

test('opens the plugin entry from the clicked channel when case ids collide', async () => {
    const pluginA = 'plugin:team-a:examples';
    const pluginB = 'plugin:team-b:examples';
    dom.inspirationAPI.getCommunityCatalog = async (channelId?: string) =>
        channelId === pluginA
            ? [makeEntry('shared-case', 'analysis', 'Team A case')]
            : channelId === pluginB
              ? [makeEntry('shared-case', 'analysis', 'Team B case')]
              : [];
    useChannels([makeChannel(pluginA, 'Team A'), makeChannel(pluginB, 'Team B')]);
    await mount();

    const buttonB = page.querySelector(`[data-community-open="shared-case"][data-source-channel="${pluginB}"]`);
    expect(buttonB).not.toBeNull();
    buttonB.dispatchEvent(new dom.Event('click', { bubbles: true }));
    await settle();

    // 进入详情自动下载：来源渠道必须是点击的那条，而不是同 id 的另一个插件渠道
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'shared-case' }),
        pluginB
    );
});

test('prefers the official entry when same-named entries share a version', async () => {
    dom.inspirationAPI.getCommunityCatalog = async (channelId?: string) =>
        channelId === 'channel-1'
            ? [{ ...makeEntry('community-extra', 'analysis', 'Community weekly'), version: 1 }]
            : [makeEntry('community-weekly', 'analysis', 'Community weekly')];
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community')]);
    await mount();
    // 版本相同时保留先出现的（官方来源在前）
    expect(page.querySelector('[data-case-id="community-weekly"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-extra"]')).toBeNull();
});

test('keeps the installed case over a same-named lower-version catalog entry', async () => {
    // 本地已装 v2 与官方清单同名同 id v1：已装卡片优先，清单条目不叠加下载卡片
    dom.inspirationAPI.listCases = async () => [
        { ...makeCase('community-weekly', 'analysis', 'Community weekly'), version: 2, installedChannelId: 'official' }
    ];
    dom.inspirationAPI.getCommunityCatalog = async () => [
        makeEntry('community-weekly', 'analysis', 'Community weekly')
    ];
    await mount();
    expect(page.querySelectorAll('[data-case-id="community-weekly"]')).toHaveLength(1);
    expect(page.querySelector('[data-community-download="community-weekly"]')).toBeNull();
});

test('lists installed cases only while their source channel stays enabled', async () => {
    // report 为内置/手动案例；community-weekly 从官方安装；community-extra 安装自已删除的来源
    dom.inspirationAPI.listCases = async () => [
        makeCase('report', 'analysis', 'Weekly report'),
        { ...makeCase('community-weekly', 'analysis', 'Community weekly'), installedChannelId: 'official' },
        { ...makeCase('community-extra', 'analysis', 'Community extra'), installedChannelId: 'channel-gone' }
    ];
    useChannels([makeChannel('official', 'Official community')]);
    await mount();
    // 启用的官方来源安装案例可见；来源已删除的已装案例不再展示；内置/手动案例不受影响
    expect(page.querySelector('[data-case-id="report"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-weekly"]')).not.toBeNull();
    expect(page.querySelector('[data-case-id="community-extra"]')).toBeNull();
    expect(page.querySelector('[data-community-download]')).toBeNull();
});

test('downloads carry the entry channel id', async () => {
    dom.inspirationAPI.getCommunityCatalog = async (channelId?: string) =>
        channelId === 'channel-1'
            ? [makeEntry('community-extra', 'analysis', 'Community extra')]
            : [makeEntry('community-weekly', 'analysis', 'Community weekly')];
    useChannels([makeChannel('official', 'Official community'), makeChannel('channel-1', 'Team community')]);
    await mount();
    // 进入详情页自动触发下载：请求带上条目自己的来源渠道，安装后历史视图据此归属
    click('[data-community-open="community-extra"]');
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'community-extra' }),
        'channel-1'
    );
    click('[data-back]');
    click('[data-community-open="community-weekly"]');
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'community-weekly' }),
        'official'
    );
});

test('renders an update action in the community detail when the catalog version is newer', async () => {
    dom.inspirationAPI.listCases = async () => [
        makeCase('report', 'analysis', 'Weekly report'),
        { ...makeCase('community-weekly', 'analysis', 'Community weekly'), installedChannelId: 'official' }
    ];
    dom.inspirationAPI.getCommunityCatalog = async () => [
        { ...makeEntry('community-weekly', 'analysis', 'Community weekly'), version: 2 }
    ];
    await mount();
    // 同名去重：可更新的清单条目（版本更高）替代已装旧版本卡片，目录只显示一份
    expect(page.querySelectorAll('[data-case-id="community-weekly"]')).toHaveLength(1);
    // 首页卡片不再展示更新按钮：更新入口收敛到详情页
    expect(page.querySelector('[data-community-download="community-weekly"]')).toBeNull();
    click('[data-community-open="community-weekly"]');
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

test('renders the localized title and subtitle in the catalog header', async () => {
    await mount();
    const heading = page.querySelector('.inspiration-heading');
    expect(heading.querySelector('h1').textContent).toBe('Inspiration');
    expect(heading.querySelector('.inspiration-subtitle').textContent).toBe(
        'Explore real examples and make something of your own.'
    );
});
