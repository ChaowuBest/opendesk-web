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
    kind: 'recipe',
    category,
    // 真实数据经主进程 schema 解析后必带 languages（缺省兜底 zh-CN），工厂模拟同一数据流
    languages: ['zh-CN'],
    title: localized(title),
    description: localized(`Description ${title}`),
    author: { name: 'OpenDesk', source: 'builtin' },
    preview: { files: [{ path: 'assets/preview.html', type: 'html', title: localized('Preview') }] },
    recipe: { prompt: localized(`Make ${title}`), agentRef: null, skills: [] },
    inputs: [
        { id: 'source', type: 'file', label: localized('Source'), required: true, samplePath: 'assets/sample.csv' }
    ],
    outputs: [{ path: 'report.html', type: 'html' }]
});
const makeEntry = (id: string, category: string, title: string) => ({
    id,
    version: 1,
    kind: 'recipe',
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
    await import('../../../main/applications/inspiration/renderer/page.js');
});

beforeEach(() => {
    store = new Map();
    downloadsListener = null;
    Object.assign(globalThis, {
        localStorage: {
            getItem: (key: string) => store.get(key) ?? null,
            setItem: (key: string, value: string) => store.set(key, value)
        }
    });
    dom.settingAPI = { loadSettingObject: async () => ({ locale: 'en-US' }), onSettingChanged: () => () => {} };
    dom.inspirationAPI = {
        listCases: async () => [makeCase('report', 'analysis', 'Weekly report')],
        getPreview: async () => ({ type: 'html', content: '<html><body><h1>Sample result</h1></body></html>' }),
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
        expect.objectContaining({ id: 'community-weekly', sha256: 'a'.repeat(64) })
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
    click('[data-open="community-weekly"]');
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
    click('[data-open="community-weekly"]');
    // 进入详情页即静默触发下载，无需手动点击下载按钮
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'community-weekly', sha256: 'a'.repeat(64) })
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
    click('[data-open="community-weekly"]');
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledTimes(1);
    // 推送下载中状态后返回再进入：不重复触发
    downloadsListener([
        { caseId: 'community-weekly', status: 'downloading', receivedBytes: 0, totalBytes: 1048576, error: '' }
    ]);
    click('[data-back]');
    click('[data-open="community-weekly"]');
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledTimes(1);
});

test('re-entering a community detail after a failed auto download retries automatically', async () => {
    await mount();
    click('[data-open="community-weekly"]');
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledTimes(1);
    downloadsListener([
        { caseId: 'community-weekly', status: 'failed', receivedBytes: 0, totalBytes: null, error: 'boom' }
    ]);
    click('[data-back]');
    click('[data-open="community-weekly"]');
    // 失败后再次进入详情页自动重试
    expect(dom.inspirationAPI.downloadCase).toHaveBeenCalledTimes(2);
});

test('switches to the installed case detail once the download finishes', async () => {
    await mount();
    click('[data-open="community-weekly"]');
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
