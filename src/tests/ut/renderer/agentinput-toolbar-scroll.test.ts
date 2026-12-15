import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { confirmModalMockShim } from '../../confirmModalMock.js';

const showConfirmModal = jest.fn(async () => true);
const executeSlashCommand = jest.fn();

describe('agent-input toolbar horizontal scroll', () => {
    let AgentInput: any;

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            Event: window.Event,
            CustomEvent: window.CustomEvent,
            customElements: window.customElements,
            MutationObserver: window.MutationObserver,
            Node: window.Node,
            requestAnimationFrame: (callback: FrameRequestCallback) => {
                callback(0);
                return 0;
            },
            cancelAnimationFrame: () => undefined,
            ResizeObserver: class {
                observe() {}
                unobserve() {}
                disconnect() {}
            }
        });
        Object.defineProperty(globalThis, 'navigator', {
            value: { languages: ['zh-CN'], language: 'zh-CN' },
            configurable: true
        });

        await jest.unstable_mockModule('../../../renderer/components/confirmModal.ts', () =>
            confirmModalMockShim({
                showConfirmModal
            })
        );
        await jest.unstable_mockModule('../../../renderer/components/imageLightbox.js', () => ({
            showImageLightbox: jest.fn()
        }));
        await jest.unstable_mockModule('../../../platforms/bridges/renderer.ts', () => ({
            NativeBridgeProxy: class {
                async getSpeechKit() {
                    return {
                        available: async () => false
                    };
                }
            }
        }));
        await jest.unstable_mockModule('../../../renderer/components/slash-command.ts', () => ({
            getSlashCommands: jest.fn(() => []),
            filterSlashCommands: jest.fn(() => []),
            executeSlashCommand,
            refreshPluginSlashCommands: jest.fn(async () => {})
        }));

        await import('../../../renderer/components/agentinput.js');
        AgentInput = window.customElements.get('agent-input');
        expect(AgentInput).toBeDefined();
    });

    beforeEach(() => {
        document.body.innerHTML = '';
    });

    function createInput() {
        const input = new AgentInput();
        input.availableModels = [{ alias: 'deepseek', model_name: 'DeepSeek' }];
        input.availableModes = [
            { id: 'standard', name: '标准' },
            { id: 'plan', name: '规划' }
        ];
        input.availableNodes = [{ id: 'local', label: 'Local' }];
        input.selectedModel = 'deepseek';
        input.selectedModeId = 'standard';
        input.selectedExecutionNodeLabel = 'Local';
        input.visionMap = {};
        input.defaultModelAlias = 'deepseek';
        input.render();
        return input;
    }

    test('宽度不足时不再隐藏工具栏项，全部按钮保持可点击', () => {
        const input = createInput();
        const toolbar = input.querySelector('.agent-input-toolbar-left') as HTMLElement;
        const items = Array.from(toolbar.querySelectorAll('.agent-input-toolbar-item'));
        expect(items.length).toBeGreaterThan(0);
        for (const item of items) {
            expect((item as HTMLElement).style.display).not.toBe('none');
        }
    });

    test('工具栏溢出时鼠标滚轮纵向滚动会转换为横向滚动', () => {
        const input = createInput();
        const toolbar = input.querySelector('.agent-input-toolbar-left') as HTMLElement;
        Object.defineProperty(toolbar, 'scrollWidth', { configurable: true, value: 300 });
        Object.defineProperty(toolbar, 'clientWidth', { configurable: true, value: 120 });
        toolbar.scrollLeft = 0;

        const wheel = new window.Event('wheel', { cancelable: true, bubbles: true });
        Object.defineProperty(wheel, 'deltaY', { value: 80 });
        Object.defineProperty(wheel, 'deltaX', { value: 0 });
        toolbar.dispatchEvent(wheel);

        expect(toolbar.scrollLeft).toBe(80);
    });

    test('模型列表和推理档位菜单的滚轮不移动工具栏，也不取消原生滚动', () => {
        const input = createInput();
        const toolbar = input.querySelector('.agent-input-toolbar-left') as HTMLElement;
        Object.defineProperty(toolbar, 'scrollWidth', { configurable: true, value: 300 });
        Object.defineProperty(toolbar, 'clientWidth', { configurable: true, value: 120 });
        toolbar.scrollLeft = 0;
        input.querySelector('#agent-input-model-btn').click();

        const wheelOn = (target: HTMLElement) => {
            const wheel = Object.assign(new window.Event('wheel', { cancelable: true, bubbles: true }), {
                deltaY: 80,
                deltaX: 0
            });
            target.dispatchEvent(wheel);
            expect(wheel.defaultPrevented).toBe(false);
            expect(toolbar.scrollLeft).toBe(0);
        };
        wheelOn(input.querySelector('#agent-input-model-list [data-model-alias]'));
        input.querySelector('.od-model-picker-expand').click();
        expect(input.querySelector('#agent-input-model-effort-submenu').hidden).toBe(false);
        wheelOn(input.querySelector('#agent-input-model-effort-list [data-effort-value]'));
    });

    test('工具栏内其它浮层（技能面板、模式下拉）的滚轮同样不移动工具栏', () => {
        const input = createInput();
        const toolbar = input.querySelector('.agent-input-toolbar-left') as HTMLElement;
        Object.defineProperty(toolbar, 'scrollWidth', { configurable: true, value: 300 });
        Object.defineProperty(toolbar, 'clientWidth', { configurable: true, value: 120 });
        toolbar.scrollLeft = 0;

        const wheelOn = (target: HTMLElement) => {
            const wheel = Object.assign(new window.Event('wheel', { cancelable: true, bubbles: true }), {
                deltaY: 80,
                deltaX: 0
            });
            target.dispatchEvent(wheel);
            expect(wheel.defaultPrevented).toBe(false);
            expect(toolbar.scrollLeft).toBe(0);
        };
        // 技能面板与模式/节点下拉都渲染在工具栏内部，滚轮应留给它们自己的列表
        wheelOn(input.querySelector('#agent-input-skill-panel .ctx-menu-list'));
        wheelOn(input.querySelector('#agent-input-mode-btn').parentElement.querySelector('.od-dropdown-panel'));
    });

    test('工具栏空白处滚轮仍然转换为横向滚动', () => {
        const input = createInput();
        const toolbar = input.querySelector('.agent-input-toolbar-left') as HTMLElement;
        Object.defineProperty(toolbar, 'scrollWidth', { configurable: true, value: 300 });
        Object.defineProperty(toolbar, 'clientWidth', { configurable: true, value: 120 });
        toolbar.scrollLeft = 0;

        const wheel = Object.assign(new window.Event('wheel', { cancelable: true, bubbles: true }), {
            deltaY: 60,
            deltaX: 0
        });
        toolbar.dispatchEvent(wheel);
        expect(toolbar.scrollLeft).toBe(60);
    });
});
