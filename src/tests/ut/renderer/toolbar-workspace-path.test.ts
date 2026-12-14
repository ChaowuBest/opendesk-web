import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

/**
 * 工具栏是通用组件，不解释副标题的语义：显示文本由调用方决定，
 * 长路径的简化在调用侧（taskview）完成，组件只负责把 titleText 挂成悬停提示。
 */
describe('工具栏副标题：显示文本与悬停提示分离', () => {
    let widgetClass:
        | (new (
              buttons?: unknown[],
              title?: string,
              layout?: string
          ) => HTMLElement & {
              setToolbarSubtitle: (subtitle: string, onClick?: () => void, label?: string, titleText?: string) => void;
              render: () => void;
          })
        | undefined;

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            customElements: window.customElements,
            ResizeObserver: class {
                observe() {}
                unobserve() {}
                disconnect() {}
            }
        });
        await import('../../../renderer/components/toolbar.ts');
        widgetClass = window.customElements.get('elastic-toolbar-widget') as typeof widgetClass;
    });

    afterAll(() => {
        document.body.innerHTML = '';
    });

    function mountWidget() {
        expect(widgetClass).toBeDefined();
        // 任务视图用的是 spread 布局（标题 + 工作空间副标题）
        const widget = new widgetClass!([], undefined, 'spread');
        document.body.appendChild(widget);
        return widget;
    }

    function subtitleButton(widget: HTMLElement) {
        return widget.querySelector('.toolbar-spread-subtitle') as HTMLElement;
    }

    test('传了 titleText 时悬停提示用完整路径，可见文本用传入的简化值', () => {
        const widget = mountWidget();
        widget.setToolbarSubtitle('~/Projects/OpenDesk', undefined, '工作空间', '/home/tester/Projects/OpenDesk');

        expect((widget.querySelector('span.ws-path') as HTMLElement).textContent).toBe('~/Projects/OpenDesk');
        expect(subtitleButton(widget).getAttribute('title')).toBe('/home/tester/Projects/OpenDesk');
    });

    test('不传 titleText 时悬停提示与可见文本一致', () => {
        const widget = mountWidget();
        widget.setToolbarSubtitle('/opt/work');

        expect((widget.querySelector('span.ws-path') as HTMLElement).textContent).toBe('/opt/work');
        expect(subtitleButton(widget).getAttribute('title')).toBe('/opt/work');
    });

    test('重新 render 后仍保留完整路径的悬停提示', () => {
        const widget = mountWidget();
        widget.setToolbarSubtitle('~/Projects/OpenDesk', undefined, '工作空间', '/home/tester/Projects/OpenDesk');
        widget.render();

        expect((widget.querySelector('span.ws-path') as HTMLElement).textContent).toBe('~/Projects/OpenDesk');
        expect(subtitleButton(widget).getAttribute('title')).toBe('/home/tester/Projects/OpenDesk');
    });

    // POSIX 路径允许含引号与尖括号，拼接进 innerHTML 前必须转义，否则属性会被提前闭合
    const trickyPath = '/home/tester/my "proj" <2>';

    test.each([
        ['setToolbarSubtitle 的属性赋值路径', false],
        ['render() 的 innerHTML 拼接路径', true]
    ])('%s 下含引号的路径不会破坏 DOM 结构', (_label, forceRender) => {
        const widget = mountWidget();
        widget.setToolbarSubtitle('~/my "proj" <2>', undefined, '工作空间', trickyPath);
        if (forceRender) widget.render();

        expect((widget.querySelector('span.ws-path') as HTMLElement).textContent).toBe('~/my "proj" <2>');
        expect(subtitleButton(widget).getAttribute('title')).toBe(trickyPath);
        // 结构没被撑坏：副标题按钮仍是路径的唯一兄弟节点
        expect(widget.querySelectorAll('.toolbar-spread-subtitle')).toHaveLength(1);
    });

    test('标题里的尖括号同样被转义，不会插进真实元素', () => {
        const widget = new widgetClass!([], '<b>任务</b>', 'spread');
        document.body.appendChild(widget);

        const titleEl = widget.querySelector('span[id^="toolbar-title-"]') as HTMLElement;
        expect(titleEl.textContent).toBe('<b>任务</b>');
        expect(titleEl.getAttribute('title')).toBe('<b>任务</b>');
        expect(widget.querySelector('b')).toBeNull();
    });

    // capsule 布局（侧边栏底部工具栏）不进副标题分支，但标题与按钮文案同样是拼 innerHTML，
    // 这里单独覆盖，避免以后有人只改 spread 分支就以为全转义了
    test('capsule 布局的标题与按钮文案同样被转义', () => {
        const injected = '<img src=x onerror=alert(1)>';
        const widget = new widgetClass!(
            [{ id: 'capsule-btn', icon: 'fa-bolt', label: injected, action: () => {} }],
            injected,
            'capsule'
        );
        document.body.appendChild(widget);

        const button = widget.querySelector('.elastic-capsule-btn') as HTMLElement;
        expect(button.querySelector('img')).toBeNull();
        expect(button.getAttribute('title')).toBe(injected);
        expect(button.textContent?.trim()).toBe(injected);

        const titleEl = widget.querySelector('.inline-block') as HTMLElement;
        expect(titleEl.textContent).toBe(injected);
        expect(widget.querySelector('img')).toBeNull();
    });
});
