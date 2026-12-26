import { afterEach, beforeAll, beforeEach, jest } from '@jest/globals';
import { parseHTML } from 'linkedom';

export function todo(trigger: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    return {
        id: 'daily',
        title: 'Report',
        content: 'Prepare the report',
        priority: 'medium',
        enabled: true,
        trigger,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        ...extra
    };
}

export function setupTodoWidget() {
    const { window } = parseHTML('<html><head></head><body></body></html>');
    const { document, HTMLElement } = window;
    const widgets: any[] = [];
    const call = jest.fn<(...args: any[]) => any>();

    beforeAll(async () => {
        Object.assign(globalThis, {
            window,
            document,
            HTMLElement,
            Element: window.Element,
            HTMLInputElement: window.HTMLInputElement,
            HTMLSelectElement: window.HTMLSelectElement,
            HTMLTextAreaElement: window.HTMLTextAreaElement,
            Event: window.Event,
            customElements: window.customElements,
            requestAnimationFrame: (callback: FrameRequestCallback) => {
                callback(0);
                return 0;
            },
            cancelAnimationFrame: () => undefined
        });
        jest.unstable_mockModule('../../../../main/applications/widget_utils.js', () => ({
            AgentOperableHTMLElement: class extends HTMLElement {}
        }));
        jest.unstable_mockModule('../../../../renderer/components/workspacePicker.js', () => ({
            showWorkspacePicker: jest.fn()
        }));
        await import('../../../../main/applications/todomgr/renderer/entry.js');
    });
    beforeEach(() => {
        call.mockReset();
        Object.assign(window, {
            applicationAPI: {
                call,
                callMainWorld: async (method: string) => (method === 'getScheduledDefinitions' ? { todos: [] } : [])
            }
        });
    });
    afterEach(() => {
        document.body.replaceChildren();
        for (const widget of widgets.splice(0)) widget.disconnectedCallback();
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    // 未挂载的表单夹具直接渲染，中心交互用例则挂载真实控件并走 connectedCallback。
    function widgetFor(plan?: ReturnType<typeof todo> | null, locale = 'en-US') {
        const widget = document.createElement('todomgr-entry-widget') as any;
        widgets.push(widget);
        widget._applyLocaleSetting({ locale });
        widget.globalTodos = plan ? [plan] : [];
        widget._cachedEvents = [];
        widget.render();
        return widget;
    }
    return { widgetFor, window, document, call };
}
