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

test('keeps previews scrollable while removing navigation and form actions', async () => {
    dom.inspirationAPI.getPreview = async () => ({
        type: 'html',
        content:
            '<html><head><meta http-equiv="refresh" content="0;url=https://example.com"></head><body><a href="https://example.com">Link</a><form action="https://example.com"><button>Submit</button></form><script>alert(1)</script><h1>Preview</h1></body></html>'
    });
    await mount();
    click('[data-open="report"]');
    await settle();
    const frame = page.querySelector('iframe');
    expect(frame.hasAttribute('inert')).toBe(false);
    const content = frame.getAttribute('srcdoc');
    expect(content).not.toContain('https://example.com');
    expect(content).not.toContain('<script');
    expect(content).toContain('disabled');
    expect(content).toContain("default-src 'none'");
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
