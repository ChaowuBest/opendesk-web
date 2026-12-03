import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

/**
 * 回归测试：AgentInput 启动时必须先加载模型列表，再加载各模型支持的推理档位映射。
 *
 * 修复前的 bug：connectedCallback 中 loadReasoningEffortSupport() 与 loadSettings()
 * 并发执行，前者检查 availableModels 时列表尚未填充而提前退出，导致 modelEffortPolicies
 * 始终为空，主页模型菜单里能选择到模型不支持的全部推理档位；
 * 只有后续触发 onSettingChanged（例如先选一次推理档位）才会重新加载映射。
 */
describe('AgentInput reasoning effort support loading', () => {
    let AgentInput: any;
    let checkReasoningEfforts: jest.Mock;

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            CustomEvent: window.CustomEvent,
            customElements: window.customElements,
            Node: window.Node,
            MutationObserver: window.MutationObserver
        });
        Object.defineProperty(globalThis, 'navigator', {
            value: { languages: ['zh-CN'], language: 'zh-CN' },
            configurable: true
        });
        (globalThis as any).ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        };

        // 模拟 Chromium 行为：以 `>` 开头的相对选择器在 querySelector 中抛 SyntaxError
        // （真实 Chromium 中 `el.querySelector('> span')` 会抛错，linkedom 则静默返回 null）
        const origQuerySelector = window.Element.prototype.querySelector;
        window.Element.prototype.querySelector = function (this: Element, selectors: string) {
            if (typeof selectors === 'string' && selectors.startsWith('>')) {
                throw new window.DOMException(
                    `Failed to execute 'querySelector' on 'Element': '${selectors}' is not a valid selector.`,
                    'SyntaxError'
                );
            }
            return origQuerySelector.call(this, selectors);
        };

        checkReasoningEfforts = jest.fn(async (models: Array<{ alias: string; model_name: string }>) => {
            const result: Record<string, { supportedEfforts: string[]; restrictUnsupportedEfforts: boolean }> = {};
            for (const m of models) {
                // gpt-5 在 model-context 中限制为 none/low/medium/high（无 max）
                if (m.model_name === 'gpt-5') {
                    result[m.alias] = {
                        supportedEfforts: ['', 'none', 'low', 'medium', 'high'],
                        restrictUnsupportedEfforts: false
                    };
                }
            }
            return result;
        });

        window.settingAPI = {
            loadSettingObject: jest.fn(async () => ({
                models: [
                    {
                        alias: 'gpt5',
                        provider_name: 'p',
                        model_name: 'gpt-5',
                        model_type: 'chat',
                        reasoning_effort: ''
                    },
                    {
                        alias: 'deepseek',
                        provider_name: 'p',
                        model_name: 'deepseek-chat',
                        model_type: 'chat',
                        reasoning_effort: ''
                    }
                ],
                default_model: 'gpt5',
                gui_config: {}
            })),
            checkVisionSupport: jest.fn(async () => ({})),
            checkReasoningEfforts
        };

        await jest.unstable_mockModule('../../../renderer/components/imageLightbox.js', () => ({
            showImageLightbox: jest.fn()
        }));

        await import('../../../renderer/components/agentinput.js');
        AgentInput = window.customElements.get('agent-input');
        expect(AgentInput).toBeDefined();
    });

    test('loadSettings 之后推理档位映射已就绪，菜单只显示模型支持的档位', async () => {
        const input = new AgentInput();
        await input.loadSettings();

        // 修复点：启动路径（loadSettings）必须加载推理档位映射
        expect(checkReasoningEfforts).toHaveBeenCalled();

        // gpt-5 仅支持 none/low/medium/high，不含 max
        expect(input.modelEffortPolicies.gpt5.supportedEfforts).toEqual(['', 'none', 'low', 'medium', 'high']);
        expect(input.getSupportedEffortValues('gpt5')).toEqual(['', 'none', 'low', 'medium', 'high']);
        expect(input.getSupportedEffortValues('gpt5')).not.toContain('max');

        // 未匹配 model-context 的模型回退到系统全部档位
        expect(input.getSupportedEffortValues('deepseek')).toEqual(['', 'none', 'low', 'medium', 'high', 'max']);
        // 未知模型同样回退系统全部档位
        expect(input.getSupportedEffortValues('not-exist')).toEqual(['', 'none', 'low', 'medium', 'high', 'max']);
    });

    test('并发加载场景下 map 为空时仍回退到系统全部档位（不崩溃）', async () => {
        const input = new AgentInput();
        // 模拟映射尚未加载完成（并发早期）
        input.availableModels = [{ alias: 'gpt5', provider_name: 'p', model_name: 'gpt-5', model_type: 'chat' }];
        input.modelEffortPolicies = {};

        expect(input.getSupportedEffortValues('gpt5')).toEqual(['', 'none', 'low', 'medium', 'high', 'max']);
    });

    test('Google 直连恢复旧任务时将无推理显示为默认且不显示该选项', async () => {
        const model = {
            alias: 'gemini',
            provider_name: 'google',
            model_name: 'models/gemini-3.5-flash-lite',
            model_type: 'chat',
            reasoning_effort: 'none'
        };
        window.settingAPI.loadSettingObject.mockResolvedValueOnce({
            models: [model],
            providers: [{ name: 'google', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai/' }],
            default_model: model.alias
        });
        checkReasoningEfforts.mockResolvedValueOnce({
            gemini: { supportedEfforts: ['', 'low', 'medium', 'high'], restrictUnsupportedEfforts: true }
        });
        const input = new AgentInput();
        await input.loadSettings();
        input.render();
        input.querySelector('#agent-input-model-btn').click();
        input.querySelector('[data-model-alias="gemini"] .od-model-picker-expand').click();

        expect(input.getDisplayedReasoningEffort()).toBe('');
        expect(input.querySelector('[data-effort-value=""][aria-checked="true"]')).not.toBeNull();
        expect(input.querySelector('[data-effort-value="none"]')).toBeNull();
        expect(input.querySelector('[data-effort-value="low"]')).not.toBeNull();
    });

    test('选中非默认推理档位后，模型按钮能插入推理档位图标（Chromium 选择器兼容）', async () => {
        const input = new AgentInput();
        input.selectedModel = 'gpt5';
        input.selectedReasoningEffort = '';
        input.availableModels = [{ alias: 'gpt5', provider_name: 'p', model_name: 'gpt-5', model_type: 'chat' }];
        input.render();
        // 初始为默认档位，按钮上无推理图标
        expect(input.querySelector('#agent-input-model-btn .agent-effort-icon')).toBeNull();

        // 选中非默认档位 low → 按钮内容必须能插入推理图标
        // （修复前使用裸的 `> span:last-child` 选择器，在真实 Chromium 中抛
        //   SyntaxError 导致图标永远无法插入）
        input.selectedReasoningEffort = 'low';
        expect(() => input._updateModelButton()).not.toThrow();
        const icon = input.querySelector('#agent-input-model-btn .agent-effort-icon');
        expect(icon).not.toBeNull();
        // low = 1 格绿色 + 3 格灰色
        expect((icon.innerHTML.match(/<rect/g) || []).length).toBe(4);
        expect((icon.innerHTML.match(/fill="#1F9D66"/g) || []).length).toBe(1);

        // 切换到 max 档位 → 4 格全绿
        input.selectedReasoningEffort = 'max';
        input._updateModelButton();
        const maxIcon = input.querySelector('#agent-input-model-btn .agent-effort-icon');
        expect(maxIcon).not.toBeNull();
        expect((maxIcon.innerHTML.match(/fill="#1F9D66"/g) || []).length).toBe(4);
    });

    test.each(['high', 'none', ''])('已有任务切换到 %s 档位时通知宿主持久化，发送与入队保留该值', async (effort) => {
        // 保存接口用 saveSettingObjectDetailed（需要拿到「已保存但未生效」的步骤信息）
        const saveSettingObjectDetailed = jest.fn(async () => ({ data: undefined, sideEffectFailures: [] }));
        window.settingAPI.saveSettingObjectDetailed = saveSettingObjectDetailed;
        const input = new AgentInput();
        await input.loadSettings();
        input.taskId = 'existing-task';
        input.setReasoningEffort('low');
        input.render();
        input.querySelector('#agent-input-model-btn').click();
        // 点模型名是快捷选默认档位，选具体档位要点开右侧箭头
        input.querySelector('[data-model-alias="gpt5"] .od-model-picker-expand').click();
        const changed = jest.fn();
        input.addEventListener('model-changed', changed);

        input.querySelector(`[data-effort-value="${effort}"]`).click();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(changed).toHaveBeenCalledWith(
            expect.objectContaining({
                detail: { model: 'gpt5', reasoningEffort: effort }
            })
        );
        expect(saveSettingObjectDetailed).not.toHaveBeenCalled();

        for (const eventName of ['submit', 'queue']) {
            input.isRunning = eventName === 'queue';
            const sent = jest.fn();
            input.addEventListener(eventName, sent);
            input.querySelector('#agent-input-textarea').value = 'hello';
            input.querySelector('#agent-input-submit-btn').click();
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(sent).toHaveBeenCalledWith(
                expect.objectContaining({
                    detail: expect.objectContaining({ selectedModel: 'gpt5', reasoningEffort: effort })
                })
            );
        }
    });

    test('新任务界面仍将所选模型和推理档位保存为全局默认值', async () => {
        const saveSettingObjectDetailed = jest.fn(async () => ({ data: undefined, sideEffectFailures: [] }));
        window.settingAPI.saveSettingObjectDetailed = saveSettingObjectDetailed;
        const input = new AgentInput();
        await input.loadSettings();
        input.render();
        input.querySelector('#agent-input-model-btn').click();
        input.querySelector('[data-model-alias="deepseek"] .od-model-picker-expand').click();

        input.querySelector('[data-effort-value="high"]').click();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(saveSettingObjectDetailed).toHaveBeenCalledWith(
            expect.objectContaining({
                default_model: 'deepseek',
                models: expect.arrayContaining([
                    expect.objectContaining({ alias: 'deepseek', reasoning_effort: 'high' })
                ])
            })
        );
    });

    test('加载任务的推理档位时立即同步按钮图标', async () => {
        const input = new AgentInput();
        await input.loadSettings();
        input.render();

        input.setReasoningEffort('high');
        const icon = input.querySelector('#agent-input-model-btn .agent-effort-icon');
        expect(icon).not.toBeNull();
        expect((icon.innerHTML.match(/fill="#1F9D66"/g) || []).length).toBe(3);

        input.setReasoningEffort('');
        expect(input.querySelector('#agent-input-model-btn .agent-effort-icon')).toBeNull();
    });

    test('异步加载模型设置不会覆盖任务显式选择的默认档位', async () => {
        const loadSettingObject = window.settingAPI.loadSettingObject;
        window.settingAPI.loadSettingObject = jest.fn(async () => ({
            models: [{ alias: 'gpt5', model_type: 'chat', reasoning_effort: 'high' }],
            default_model: 'gpt5'
        }));
        try {
            const input = new AgentInput();
            const loading = input.loadSettings();
            input.setReasoningEffort('');
            await loading;
            expect(input.selectedReasoningEffort).toBe('');
        } finally {
            window.settingAPI.loadSettingObject = loadSettingObject;
        }
    });

    test('任务尚无推理档位且模型设置未加载时，仍能继承模型配置', async () => {
        const loadSettingObject = window.settingAPI.loadSettingObject;
        window.settingAPI.loadSettingObject = jest.fn(async () => ({
            models: [{ alias: 'gpt5', model_type: 'chat', reasoning_effort: 'high' }],
            default_model: 'gpt5'
        }));
        try {
            const input = new AgentInput();
            const loading = input.loadSettings();
            input.setReasoningEffort(undefined);
            await loading;
            expect(input.selectedReasoningEffort).toBe('high');
        } finally {
            window.settingAPI.loadSettingObject = loadSettingObject;
        }
    });
});
