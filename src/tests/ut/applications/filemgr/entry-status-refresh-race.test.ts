import { expect, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

function createStatus(mode: string) {
    return {
        status: 'running',
        mode,
        alerts: mode === 'base-only' ? [{ code: 'embed_model_missing' }] : [],
        sources: [],
        storage: { mode },
        unavailable_roots: {},
        readonly: false
    };
}

test('filemgr entry ignores a stale refresh response after a newer status push', async () => {
    const g = globalThis as any;
    const { window } = parseHTML('<!doctype html><html><head></head><body></body></html>');
    g.window = window;
    g.document = window.document;
    g.HTMLElement = window.HTMLElement;
    g.customElements = window.customElements;
    g.requestAnimationFrame = (cb: (time: number) => void) => setTimeout(() => cb(Date.now()), 0);
    g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
    g.ResizeObserver = class {
        observe() {}
        disconnect() {}
    };
    window.requestAnimationFrame = g.requestAnimationFrame;
    window.cancelAnimationFrame = g.cancelAnimationFrame;

    const initialSettings = {
        locale: 'zh-CN',
        default_workspace: '/workspace',
        default_embedding_model: 'embed',
        models: [{ alias: 'embed', provider_name: 'fixture', model_name: 'bge-m3', model_type: 'embedding' }],
        providers: [{ name: 'fixture', base_url: 'http://127.0.0.1:1/v1', api_key: '' }],
        applications: { filemgr: { entries: [] } }
    };
    const clearedSettings = { ...initialSettings, default_embedding_model: '' };
    const fullStatus = createStatus('full');
    const baseStatus = createStatus('base-only');

    let statusCalls = 0;
    let resolvePendingStatus: ((status: unknown) => void) | null = null;
    let statusHandler: ((payload: unknown) => void) | null = null;
    let settingChangedHandler: ((settings: unknown) => void) | null = null;
    window.applicationAPI = {
        call: async (methodName: string) => {
            if (methodName === 'getFileSystemStatus') {
                statusCalls++;
                if (statusCalls === 1) return fullStatus;
                if (statusCalls === 2) {
                    return await new Promise((resolve) => {
                        resolvePendingStatus = resolve;
                    });
                }
                return baseStatus;
            }
            return null;
        },
        subscribe: async (eventName: string, handler: (payload: unknown) => void) => {
            if (eventName === 'onStatusChanged') statusHandler = handler;
            return () => {};
        },
        unsubscribe: async () => {}
    };
    window.settingAPI = {
        loadSettingObject: async () => initialSettings,
        onSettingChanged: (callback: (settings: unknown) => void) => {
            settingChangedHandler = callback;
            return () => {};
        }
    };
    window.workspaceAPI = { listDirectory: async () => [], listDrives: async () => [] };

    const warn = console.warn;
    console.warn = () => {};
    let widget: any = null;
    try {
        await import('../../../../main/applications/filemgr/renderer/entry.js');
        widget = window.document.createElement('filemgr-entry-widget');
        window.document.body.appendChild(widget);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(statusCalls).toBe(1);
        expect(widget.querySelector('.fs-status-label')?.textContent).toContain('完整索引');

        settingChangedHandler?.(clearedSettings);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(statusCalls).toBe(2);
        expect(typeof resolvePendingStatus).toBe('function');

        statusHandler?.({ snapshot: baseStatus });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(widget.querySelector('.fs-status-label')?.textContent).toContain('基础索引');

        resolvePendingStatus?.(fullStatus);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(widget.querySelector('.fs-status-label')?.textContent).toContain('基础索引');
    } finally {
        widget?.remove();
        console.warn = warn;
        delete g.window;
        delete g.document;
        delete g.HTMLElement;
        delete g.customElements;
        delete g.requestAnimationFrame;
        delete g.cancelAnimationFrame;
        delete g.ResizeObserver;
        delete window.applicationAPI;
        delete window.settingAPI;
        delete window.workspaceAPI;
    }
});
