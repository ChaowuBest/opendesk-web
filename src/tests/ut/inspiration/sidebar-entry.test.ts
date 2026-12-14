import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

let dom: any;
let sidebar: any;
const openInspiration = jest.fn();
const openApplication = jest.fn();
const getApplicationList = jest.fn<any>();

beforeAll(async () => {
    dom = parseHTML('<!doctype html><html><body></body></html>').window;
    Object.assign(globalThis, {
        window: dom,
        document: dom.document,
        HTMLElement: dom.HTMLElement,
        Element: dom.Element,
        CustomEvent: dom.CustomEvent,
        Event: dom.Event,
        customElements: dom.customElements,
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }
    });
    await import('../../../renderer/components/sidebar.js');
});

beforeEach(async () => {
    openInspiration.mockReset();
    openApplication.mockReset();
    getApplicationList.mockReset().mockResolvedValue([]);
    dom.globalControlAPI = { openInspiration, openApplication };
    dom.applicationRegistryAPI = {
        getApplicationList,
        call: async () => ({}),
        callMainWorld: async () => undefined
    };
    dom.taskManagerAPI = { subscribeTaskListUpdate: async () => () => {} };
    sidebar = document.createElement('main-sidebar');
    sidebar._t = (key: string) => (key === 'renderer.inspiration.title' ? '灵感' : key);
    sidebar.render();
    sidebar.setUpEventListeners();
    await sidebar.reloadApplicationList();
});

afterEach(() => sidebar.disconnectedCallback());

function click(selector: string): void {
    sidebar.querySelector(selector).dispatchEvent(new dom.Event('click', { bubbles: true }));
}

test('shows Inspiration only within the Apps popover, even with no registered apps', () => {
    expect(sidebar.querySelector('#open-inspiration-btn')).toBeNull();
    expect(sidebar.querySelector('#sb-collapsed-inspiration')).toBeNull();
    const entry = sidebar.querySelector('#app-popover [data-inspiration-app-entry]');
    expect(entry).not.toBeNull();
    expect(entry.tagName).toBe('BUTTON');
    expect(entry.textContent).toBe('灵感');
    expect(entry.dataset.bundleName).toBeUndefined();
});

test.each(['#open-apps-btn', '#sb-collapsed-apps'])('opens Inspiration through %s and closes the popover', (anchor) => {
    sidebar.currentTaskId = 'previous-task';
    click(anchor);
    expect(sidebar.querySelector('#app-popover').classList.contains('sb-app-popover-hidden')).toBe(false);
    click('[data-inspiration-app-entry]');
    expect(openInspiration).toHaveBeenCalledTimes(1);
    expect(openApplication).not.toHaveBeenCalled();
    expect(sidebar.currentTaskId).toBeNull();
    expect(sidebar.querySelector('#app-popover').classList.contains('sb-app-popover-hidden')).toBe(true);
    expect(sidebar.querySelector(anchor).classList.contains('sb-nav-btn-active')).toBe(false);
});

test('does not expose application-management actions for Inspiration while normal app routing remains intact', async () => {
    getApplicationList.mockResolvedValue([{ bundleName: 'notes', name: 'Notes', source: 'user' }]);
    await sidebar.reloadApplicationList();
    const menu = jest.spyOn(sidebar, '_showAppContextMenu').mockImplementation(() => {});
    sidebar
        .querySelector('[data-inspiration-app-entry]')
        .dispatchEvent(new dom.Event('contextmenu', { bubbles: true, cancelable: true }));
    expect(menu).not.toHaveBeenCalled();
    click('[data-bundle-name="notes"]');
    expect(openApplication).toHaveBeenCalledWith('notes');
    expect(openInspiration).not.toHaveBeenCalled();
});

test('keeps the built-in entry available while the application registry is loading', async () => {
    let finish!: (apps: unknown[]) => void;
    getApplicationList.mockImplementation(
        () =>
            new Promise((resolve) => {
                finish = resolve;
            })
    );
    const pending = sidebar.reloadApplicationList();
    expect(sidebar.querySelector('[data-inspiration-app-entry]')).not.toBeNull();
    click('[data-inspiration-app-entry]');
    expect(openInspiration).toHaveBeenCalledTimes(1);
    finish([]);
    await pending;
    expect(sidebar.querySelectorAll('[data-inspiration-app-entry]')).toHaveLength(1);
});

test('retains Inspiration when registry loading fails and avoids stale application results', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
        getApplicationList.mockRejectedValueOnce(new Error('Registry unavailable'));
        await sidebar.reloadApplicationList();
        expect(sidebar.querySelector('[data-inspiration-app-entry]')).not.toBeNull();

        let finishOld!: (apps: unknown[]) => void;
        getApplicationList.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishOld = resolve;
                })
        );
        const oldRequest = sidebar.reloadApplicationList();
        getApplicationList.mockResolvedValueOnce([{ bundleName: 'notes', name: 'Notes' }]);
        await sidebar.reloadApplicationList();
        finishOld([{ bundleName: 'old-app', name: 'Outdated app' }]);
        await oldRequest;
        expect(sidebar.querySelector('[data-bundle-name="notes"]')).not.toBeNull();
        expect(sidebar.querySelector('[data-bundle-name="old-app"]')).toBeNull();
        expect(sidebar.querySelectorAll('[data-inspiration-app-entry]')).toHaveLength(1);
    } finally {
        log.mockRestore();
    }
});
