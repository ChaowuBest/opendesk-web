import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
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
let dom: any;
let page: any;
let store: Map<string, string>;
let resetLanguageFilter: () => void;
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
    resetLanguageFilter = (await import('../../../main/applications/inspiration/renderer/page.js'))
        .resetInspirationSessionLanguageFilter;
});

beforeEach(() => {
    resetLanguageFilter();
    store = new Map();
    Object.assign(globalThis, {
        localStorage: {
            getItem: (key: string) => store.get(key) ?? null,
            setItem: (key: string, value: string) => store.set(key, value)
        }
    });
    dom.settingAPI = { loadSettingObject: async () => ({ locale: 'en-US' }), onSettingChanged: () => () => {} };
    dom.inspirationAPI = {
        listCases: async () => [
            makeCase('report', 'analysis', 'Weekly report'),
            makeCase('meeting', 'productivity', 'Meeting actions')
        ],
        getPreview: async () => ({ type: 'html', content: '<html><body><h1>Sample result</h1></body></html>' }),
        listTargets: async () => [{ taskId: 'task-1', title: 'Existing task' }]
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

test('filters cases by category, search and persisted favorites', async () => {
    await mount();
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(2);
    click('[data-category="analysis"]');
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(1);
    click('[data-favorite="report"]');
    click('[data-category="favorites"]');
    expect(page.querySelector('[data-case-id="report"]')).not.toBeNull();
    expect(JSON.parse(store.get('opendesk-inspiration-favorites')!)).toEqual(['report']);
    const search = page.querySelector('[data-search]');
    search.value = 'unrelated';
    search.dispatchEvent(new dom.Event('input', { bubbles: true }));
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(0);
    expect(page.textContent).toContain('No matching inspirations');
});

test('isolates HTML previews and shows that reserved experts are not active', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.recipe.agentRef = 'future-expert' as any;
    dom.inspirationAPI.listCases = async () => [item];
    await mount();
    click('[data-open="report"]');
    await settle();
    const frame = page.querySelector('iframe');
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).toContain('Sample result');
    expect(page.textContent).toContain('This version uses the main Agent');
});

test('keeps previews scrollable with in-page anchors while removing navigation and form actions', async () => {
    dom.inspirationAPI.getPreview = async () => ({
        type: 'html',
        content:
            '<html><head><meta http-equiv="refresh" content="0;url=https://example.com"></head><body><a href="https://example.com">Link</a><a class="button" href="#workshop">了解活动 / Explore</a><form action="https://example.com"><button>Submit</button></form><script>alert(1)</script><h1>Preview</h1></body></html>'
    });
    await mount();
    click('[data-open="report"]');
    await settle();
    const frame = page.querySelector('iframe');
    expect(frame.hasAttribute('inert')).toBe(false);
    const content = frame.getAttribute('srcdoc');
    // 页内锚点改写为 about:srcdoc 片段：sandboxed srcdoc iframe 的 base URL 继承宿主，
    // 纯 # 片段会跨域导航加载宿主应用自身；改写后仍可同文档滚动
    expect(content).toContain('href="about:srcdoc#workshop"');
    expect(content).not.toContain('href="#workshop"');
    expect(content).not.toContain('https://example.com');
    expect(content).not.toContain('<script');
    expect(content).toContain('disabled');
    expect(content).toContain("default-src 'none'");
});

test('opens the current preview asset in an external browser from the preview heading', async () => {
    dom.inspirationAPI.openPreviewExternal = jest.fn().mockResolvedValue(undefined);
    await mount();
    click('[data-open="report"]');
    await settle();
    click('[data-preview-external]');
    await settle();
    expect(dom.inspirationAPI.openPreviewExternal).toHaveBeenCalledWith('report', 'assets/preview.html');
});

test('reports an error status when opening the preview externally fails', async () => {
    dom.inspirationAPI.openPreviewExternal = jest.fn().mockRejectedValue(new Error('open failed'));
    await mount();
    click('[data-open="report"]');
    await settle();
    click('[data-preview-external]');
    await settle();
    expect(dom.inspirationAPI.openPreviewExternal).toHaveBeenCalledWith('report', 'assets/preview.html');
    expect(page.querySelector('[data-status]').textContent).toContain('Could not open this output');
});

test('template outputs mapped to template files are previewable while others stay informational', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.kind = 'template';
    item.template = { entry: 'assets/preview.html', files: ['assets/preview.html'] };
    item.outputs = [
        { path: 'template/assets/preview.html', type: 'html' },
        { path: 'template/assets/missing.html', type: 'html' }
    ] as any;
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.getPreview = jest
        .fn()
        .mockImplementation(async (_caseId: string, path: string) =>
            path === 'template/assets/preview.html'
                ? { type: 'html', content: '<h1>Template source</h1>' }
                : { type: 'html', content: '<h1>Sample result</h1>' }
        );
    await mount();
    click('[data-open="report"]');
    await settle();
    expect(page.querySelector('[data-output="0"]')).not.toBeNull();
    expect(page.querySelector('[data-output="1"]')).toBeNull();
    click('[data-output="0"]');
    await settle();
    expect(dom.inspirationAPI.getPreview).toHaveBeenCalledWith('report', 'template/assets/preview.html');
    expect(page.querySelector('iframe').getAttribute('srcdoc')).toContain('Template source');
    expect(page.querySelector('[data-preview-note]').textContent).toBe('From template source');
    expect(page.querySelector('[data-output="0"]').classList.contains('active')).toBe(true);
    expect(page.querySelector('[data-preview="0"]').classList.contains('active')).toBe(false);
    click('[data-preview="0"]');
    await settle();
    expect(page.querySelector('[data-output="0"]').classList.contains('active')).toBe(false);
    expect(page.querySelector('iframe').getAttribute('srcdoc')).toContain('Sample result');
});

test('runs browser-marked template outputs in an embedded webview instead of a sandboxed iframe', async () => {
    const item = makeCase('landing', 'website', 'Landing page');
    item.kind = 'template';
    item.template = { entry: 'assets/index.html', files: ['assets/index.html'] };
    item.preview = { files: [{ path: 'assets/index.html', type: 'html', title: localized('Preview') }] };
    item.outputs = [{ path: 'template/assets/index.html', type: 'html', preview: 'browser' }] as any;
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.getPreview = jest
        .fn()
        .mockImplementation(async (_caseId: string, assetPath: string) =>
            assetPath === 'template/assets/index.html'
                ? { type: 'html-live', url: 'inspiration-preview://landing/assets/index.html' }
                : { type: 'html', content: '<h1>Sample result</h1>' }
        );
    await mount();
    click('[data-open="landing"]');
    await settle();
    // 未标记的示例预览仍走静态沙箱 iframe
    expect(page.querySelector('webview')).toBeNull();
    expect(page.querySelector('iframe')).not.toBeNull();
    click('[data-output="0"]');
    await settle();
    const view = page.querySelector('webview');
    expect(view).not.toBeNull();
    expect(view.getAttribute('src')).toBe('inspiration-preview://landing/assets/index.html');
    expect(view.getAttribute('partition')).toBe('persist:opendesk-inspiration-preview');
    expect(view.getAttribute('webpreferences')).toBe('nodeIntegration=no,contextIsolation=yes');
    expect(page.querySelector('iframe')).toBeNull();
});

test('runs games-category HTML previews in an embedded webview automatically', async () => {
    const item = makeCase('mini-game', 'games', 'Mini game');
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.getPreview = jest
        .fn()
        .mockResolvedValue({ type: 'html-live', url: 'inspiration-preview://mini-game/assets/preview.html' });
    await mount();
    click('[data-open="mini-game"]');
    await settle();
    const view = page.querySelector('webview');
    expect(view).not.toBeNull();
    expect(view.getAttribute('src')).toBe('inspiration-preview://mini-game/assets/preview.html');
    expect(page.querySelector('iframe')).toBeNull();
    // 返回列表时 webview 随详情页一并销毁
    click('[data-back]');
    await settle();
    expect(page.querySelector('webview')).toBeNull();
});

test('sizes the preview webview to fill the stage instead of a percentage height chain', () => {
    // Electron webview 的 guest 视口尺寸来自宿主元素盒模型；在 flex 滚动容器里 height:100%
    // 的百分比高度链不可靠，guest 会停在初始默认尺寸（300x150），游戏案例表现为渲染区域
    // 不占满预览舞台。内置浏览器应用的做法是舞台 position:relative + webview 绝对定位铺满，
    // 尺寸解析完全不经过百分比高度链，这里按同样约定守卫。
    const css = readFileSync(
        new URL('../../../main/applications/inspiration/renderer/styles.css', import.meta.url),
        'utf8'
    );
    const stageRule = /\.inspiration-preview-stage\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    // 绝对定位的包含块：舞台必须是 position:relative（首个匹配是主样式，媒体查询分支在后）
    expect(stageRule).toContain('position: relative');
    const webviewRule = /\.inspiration-preview-stage webview\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(webviewRule).toContain('position: absolute');
    expect(webviewRule).toMatch(/top:\s*0/);
    expect(webviewRule).toMatch(/left:\s*0/);
    expect(webviewRule).toContain('width: 100%');
    expect(webviewRule).toContain('height: 100%');
});

test('recipe outputs jump to the matching sample preview while unmatched ones stay informational', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.preview = { files: [{ path: 'assets/analysis.html', type: 'html', title: localized('Dashboard') }] };
    item.outputs = [
        { path: 'analysis.html', type: 'html' },
        { path: 'extra.txt', type: 'text' }
    ] as any;
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.getPreview = jest
        .fn()
        .mockResolvedValue({ type: 'html', content: '<html><body><h1>Sample result</h1></body></html>' });
    await mount();
    click('[data-open="report"]');
    await settle();
    expect(page.querySelector('[data-output="0"]')).not.toBeNull();
    expect(page.querySelector('[data-output="1"]')).toBeNull();
    expect(page.querySelector('.inspiration-output-list code')).not.toBeNull();
    click('[data-output="0"]');
    await settle();
    expect(dom.inspirationAPI.getPreview).toHaveBeenCalledWith('report', 'assets/analysis.html');
    expect(page.querySelector('iframe').getAttribute('srcdoc')).toContain('Sample result');
    expect(page.querySelector('[data-preview-note]').textContent).toBe('Sample result');
    expect(page.querySelector('[data-preview="0"]').classList.contains('active')).toBe(true);
    expect(page.querySelector('[data-output="0"]').classList.contains('active')).toBe(false);
});

test('oversized outputs explain the preview limit instead of offering a retry', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.kind = 'template';
    item.template = { entry: 'assets/preview.html', files: ['assets/preview.html'] };
    item.outputs = [{ path: 'template/assets/preview.html', type: 'html' }] as any;
    dom.inspirationAPI.listCases = async () => [item];
    dom.inspirationAPI.getPreview = jest
        .fn()
        .mockImplementation(async (_caseId: string, path: string) =>
            path === 'template/assets/preview.html'
                ? Promise.reject(Object.assign(new Error('file too large'), { code: 'fileTooLarge' }))
                : { type: 'html', content: '<h1>Sample result</h1>' }
        );
    dom.inspirationAPI.openPreviewExternal = jest.fn().mockResolvedValue(undefined);
    await mount();
    click('[data-open="report"]');
    await settle();
    expect(page.querySelector('iframe')).not.toBeNull();
    click('[data-output="0"]');
    await settle();
    expect(page.querySelector('[data-preview-stage]').textContent).toContain('This output is too large');
    expect(page.querySelector('[data-preview-retry]')).toBeNull();
    // 超限产物在内嵌预览之外仍可在系统默认浏览器中打开
    click('[data-preview-external]');
    await settle();
    expect(dom.inspirationAPI.openPreviewExternal).toHaveBeenCalledWith('report', 'template/assets/preview.html');
});

test('restores the existing detail and edited recipe after reconnecting', async () => {
    await mount();
    click('[data-open="report"]');
    await settle();
    const prompt = page.querySelector('[data-prompt]');
    prompt.value = 'Keep my edit';
    prompt.dispatchEvent(new dom.Event('input', { bubbles: true }));
    page.remove();
    document.body.append(page);
    await settle();
    expect(page.querySelector('[data-prompt]').value).toBe('Keep my edit');
    expect(page.querySelector('[data-back]')).not.toBeNull();
});

test('locks duplicate launches, retries the same request and preserves edited prompts', async () => {
    let reject!: (error: Error) => void;
    launch.mockImplementationOnce(
        () =>
            new Promise((_, fail) => {
                reject = fail;
            })
    );
    await mount();
    click('[data-open="report"]');
    await settle();
    const prompt = page.querySelector('[data-prompt]');
    prompt.value = 'My custom report';
    prompt.dispatchEvent(new dom.Event('input', { bubbles: true }));
    click('[data-launch="task"]');
    click('[data-launch="task"]');
    expect(launch).toHaveBeenCalledTimes(1);
    reject(new Error('Try again'));
    await settle();
    expect(page.textContent).toContain('Try again');
    click('[data-launch="task"]');
    await settle();
    expect(launch).toHaveBeenCalledTimes(2);
    expect(launch.mock.calls[0][0]).toEqual(launch.mock.calls[1][0]);
    expect(launch.mock.calls[1][0]).toMatchObject({
        caseId: 'report',
        prompt: 'My custom report',
        useSampleInputs: true
    });
});

test('does not replace the current preview with an old response', async () => {
    let finishOld!: (value: any) => void;
    dom.inspirationAPI.getPreview = jest
        .fn<any>()
        .mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishOld = resolve;
                })
        )
        .mockResolvedValue({ type: 'html', content: '<h1>Meeting preview</h1>' });
    await mount();
    click('[data-open="report"]');
    click('[data-back]');
    click('[data-open="meeting"]');
    await settle();
    finishOld({ type: 'html', content: '<h1>Old report preview</h1>' });
    await settle();
    expect(page.querySelector('iframe').getAttribute('srcdoc')).toContain('Meeting preview');
    expect(page.querySelector('iframe').getAttribute('srcdoc')).not.toContain('Old report');
});

test('requires a selected file when sample inputs are disabled', async () => {
    await mount();
    click('[data-open="report"]');
    await settle();
    const samples = page.querySelector('[data-use-samples]');
    samples.checked = false;
    samples.dispatchEvent(new dom.Event('change', { bubbles: true }));
    click('[data-launch="task"]');
    expect(launch).not.toHaveBeenCalled();
    expect(page.textContent).toContain('Provide “Source” or enable sample files.');
});

test('starts a new preparation request after an invalid receipt', async () => {
    const error = Object.assign(new Error('Receipt is invalid'), { code: 'invalidReceipt' });
    launch.mockRejectedValueOnce(error);
    await mount();
    click('[data-open="report"]');
    await settle();
    click('[data-launch="task"]');
    await settle();
    click('[data-launch="task"]');
    await settle();
    expect(launch).toHaveBeenCalledTimes(2);
    expect(launch.mock.calls[0][0].requestId).not.toBe(launch.mock.calls[1][0].requestId);
});

test('sends required text input values separately from the edited recipe', async () => {
    const item = makeCase('report', 'analysis', 'Weekly report');
    item.inputs = [{ id: 'brand', type: 'text', label: localized('Brand'), required: true }] as any;
    dom.inspirationAPI.listCases = async () => [item];
    await mount();
    click('[data-open="report"]');
    await settle();
    const input = page.querySelector('[data-text-input="brand"]');
    input.value = 'Acme';
    input.dispatchEvent(new dom.Event('input', { bubbles: true }));
    click('[data-launch="task"]');
    expect(launch).toHaveBeenCalledWith(
        expect.objectContaining({ inputValues: { brand: 'Acme' }, prompt: 'Make Weekly report' })
    );
});

test('filters cases by the selected language and keeps the session choice', async () => {
    const chinese = makeCase('chinese', 'analysis', 'Chinese report');
    const bilingual = makeCase('bilingual', 'analysis', 'Bilingual report');
    bilingual.languages = ['zh-CN', 'en-US'];
    const english = makeCase('english', 'analysis', 'English report');
    english.languages = ['en-US'];
    dom.inspirationAPI.listCases = async () => [chinese, bilingual, english];
    await mount();
    // 默认选中“全部语言”：不按语言过滤，三个案例全部可见
    const select = page.querySelector('[data-language-select]');
    expect(select.value).toBe('all');
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(3);
    // 单选精确语义：切换中文后仅中文与双语案例可见
    select.querySelector('option[value="zh-CN"]').selected = true;
    select.dispatchEvent(new dom.Event('change', { bubbles: true }));
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(2);
    expect(page.querySelector('[data-case-id="english"]')).toBeNull();
    // 卡片徽标按界面语言显示本地化语言名
    expect(page.querySelector('[data-case-id="chinese"] .inspiration-language-badge').textContent).toBe(
        'Chinese (Simplified)'
    );
    // 元素重建后（模块级会话状态）语言选择保持，浏览不因切页丢失
    page.remove();
    document.body.append(page);
    await settle();
    expect(page.querySelector('[data-language-select]').value).toBe('zh-CN');
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(2);
    // 切回“全部语言”后不再按语言过滤
    const rerendered = page.querySelector('[data-language-select]');
    rerendered.querySelector('option[value="all"]').selected = true;
    rerendered.dispatchEvent(new dom.Event('change', { bubbles: true }));
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(3);
});

test('renders unknown language codes as-is and keeps all languages as the default', async () => {
    const exotic = makeCase('exotic', 'analysis', 'Exotic report');
    exotic.languages = ['th-TH'];
    dom.inspirationAPI.listCases = async () => [exotic];
    await mount();
    // th-TH 不在词表中：下拉选项与徽标都原样展示语言码
    const select = page.querySelector('[data-language-select]');
    expect(select.querySelector('option[value="th-TH"]').textContent).toBe('th-TH');
    expect(page.querySelector('.inspiration-language-badge').textContent).toBe('th-TH');
    // 默认“全部语言”：不按语言过滤，案例可见
    expect(select.value).toBe('all');
    expect(page.querySelectorAll('[data-case-id]')).toHaveLength(1);
});
