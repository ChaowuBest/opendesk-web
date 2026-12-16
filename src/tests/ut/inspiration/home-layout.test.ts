import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

let dom: any;
let HomePage: any;
let setupIntegration: typeof import('../../../main/applications/inspiration/renderer/home-integration.js').setupInspirationHomeIntegration;
let host: HTMLElement;
let page: any;
let integration: ReturnType<typeof setupIntegration>;
let observed: Element[];
let resizeCallback: () => void;
let disconnected: boolean;
let viewportHeight: number;

beforeAll(async () => {
    dom = parseHTML('<!doctype html><html><body></body></html>').window;
    Object.assign(globalThis, {
        window: dom,
        document: dom.document,
        HTMLElement: dom.HTMLElement,
        CustomEvent: dom.CustomEvent,
        MutationObserver: dom.MutationObserver,
        customElements: dom.customElements,
        getComputedStyle: () => ({ marginTop: '0px', marginBottom: '0px' }),
        requestAnimationFrame: () => 0,
        ResizeObserver: class {
            constructor(callback: () => void) {
                resizeCallback = callback;
            }
            observe(element: Element) {
                observed.push(element);
            }
            disconnect() {
                disconnected = true;
            }
        }
    });
    Object.defineProperty(globalThis, 'navigator', {
        value: { languages: ['en-US'], language: 'en-US' },
        configurable: true
    });
    jest.unstable_mockModule('../../../renderer/components/workspacePicker.ts', () => ({
        showWorkspacePicker: jest.fn()
    }));
    await import('../../../renderer/components/homepage.js');
    ({ setupInspirationHomeIntegration: setupIntegration } =
        await import('../../../main/applications/inspiration/renderer/home-integration.js'));
    HomePage = dom.customElements.get('home-page');
});

beforeEach(() => {
    observed = [];
    disconnected = false;
    viewportHeight = 500;
    dom.settingAPI = { loadSettingObject: () => new Promise(() => {}) };
    dom.globalControlAPI = { openInspiration: jest.fn() };
    host = document.createElement('div');
    Object.defineProperty(host, 'clientHeight', { get: () => viewportHeight });
    page = new HomePage();
    page._initWorkspaceBar = () => {};
    page.render();
    const recommendation = page.querySelector('#home-recommendation');
    recommendation.innerHTML =
        '<div class="rec-panel"><div class="rec-content"><div class="rec-scroll"></div>' +
        '<div class="rec-footer" data-category-footer></div></div></div>';
    recommendation.setCategoryFooter = jest.fn((_category: string, footer: HTMLElement | null) => {
        recommendation.querySelector('[data-category-footer]').replaceChildren(...(footer ? [footer] : []));
    });
    host.append(page);
    document.body.append(host);
});

afterEach(() => {
    integration?.dispose();
    host.remove();
});

test.each(['zh-CN', 'en-US'])(
    'mounts the %s shortcut in the recommendation footer outside its scrolling items',
    (locale) => {
        integration = setupIntegration(page, locale);
        const entry = page.querySelector('#hp-inspiration-entry');
        expect(entry).not.toBeNull();
        expect(entry.closest('.rec-panel')).not.toBeNull();
        expect(entry.closest('[data-category-footer]')).not.toBeNull();
        expect(entry.closest('.rec-scroll')).toBeNull();
        expect(page.querySelector('.inspiration-home-entry-row')).toBeNull();
        expect(page.querySelector('#home-recommendation').setCategoryFooter).toHaveBeenCalledWith('recommend', entry);
        entry.click();
        expect(dom.globalControlAPI.openInspiration).toHaveBeenCalledTimes(1);
    }
);

test('observes input and recommendation height changes while retaining recommendation recovery', () => {
    integration = setupIntegration(page, 'en-US');
    const inputBlock = page.querySelector('#agent-input-main').parentElement;
    const recommendationPanel = page.querySelector('#home-recommendation');
    const container = page.querySelector('#hp-container');
    const recommendations = page.querySelector('.hp-rec-wrapper');
    let inputHeight = 90;
    for (const child of [...container.children] as HTMLElement[]) {
        child.getBoundingClientRect = () => ({ height: child === inputBlock ? inputHeight : 30 }) as DOMRect;
    }
    Object.defineProperty(recommendations, 'scrollHeight', { value: 260 });
    page._setupRecFitObserver();
    expect(observed).toContain(inputBlock);
    expect(observed).toContain(recommendationPanel);
    viewportHeight = 640;
    resizeCallback();
    expect(recommendations.classList.contains('hp-rec-hidden')).toBe(false);
    inputHeight = 320;
    resizeCallback();
    expect(recommendations.classList.contains('hp-rec-hidden')).toBe(true);
    inputHeight = 90;
    resizeCallback();
    expect(recommendations.classList.contains('hp-rec-hidden')).toBe(false);
    host.remove();
    expect(disconnected).toBe(true);
});
