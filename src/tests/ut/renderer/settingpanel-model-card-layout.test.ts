import { beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import { parseHTML } from 'linkedom';
import { createRendererTranslator } from '../../../renderer/locale.ts';
import { zhCn } from '../../../locale/zh-cn.js';
import { declaration, ruleBody } from './cssRules.js';

const settingPanelCss = fs.readFileSync(new URL('../../../renderer/styles/settingpanel.css', import.meta.url), 'utf8');
const panelCss = () => settingPanelCss;

describe('setting-panel model card layout', () => {
    let window: any;
    let document: any;

    beforeAll(async () => {
        const parsed = parseHTML('<!doctype html><html><body></body></html>');
        window = parsed.window;
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            CustomEvent: window.CustomEvent,
            Event: window.Event,
            customElements: window.customElements,
            requestAnimationFrame: (callback: FrameRequestCallback) => {
                callback(0);
                return 0;
            },
            cancelAnimationFrame: () => undefined
        });
        Object.defineProperty(globalThis, 'navigator', {
            value: { languages: ['zh-CN'], language: 'zh-CN' },
            configurable: true
        });

        await import('../../../renderer/components/settingpanel.js');
    });

    beforeEach(() => {
        document = window.document;
        document.body.innerHTML = '';
    });

    function createPanel() {
        const panel = document.createElement('setting-panel') as any;
        panel.currentData = {
            locale: 'zh-CN',
            resolved_locale: 'zh-CN',
            gui_config: {},
            applications: {},
            providers: [],
            models: []
        };
        panel.appVersion = '0.4.4';
        panel._t = createRendererTranslator(panel.currentData);
        return panel;
    }

    function renderCard(panel: any, model: Record<string, any>) {
        panel.innerHTML = panel.renderModelCard(model, 0);
        return panel.querySelector('.sp-model-card');
    }

    test('标签集中在标题下方的独立行，标题不再与标签同行', () => {
        const panel = createPanel();
        const card = renderCard(panel, {
            alias: 'deepseek-v4.1-flash',
            provider_name: 'inferai',
            model_name: 'deepseek-v4.1-flash-inferai',
            model_type: 'chat',
            reasoning_effort: 'high',
            context_length: 512000,
            max_output_tokens: 128000
        });
        expect(card).not.toBeNull();
        const title = card.querySelector('.sp-card-title');
        const tagsRow = card.querySelector('.sp-model-card-tags');
        const desc = card.querySelector('.sp-card-desc');
        // 标题 / 标签行 / 全路径依次排布，标签不参与标题行布局
        expect(title.nextElementSibling).toBe(tagsRow);
        expect(tagsRow.nextElementSibling).toBe(desc);
        // 类型、推理档位、上下文、输出上限四个标签全部落在标签行
        expect(card.querySelectorAll('.sp-tag')).toHaveLength(4);
        expect(tagsRow.querySelectorAll('.sp-tag')).toHaveLength(4);
        // 语言包必须提供短文案本身；渲染值再与该键比对，渲染走错键也会红
        expect(zhCn['config.model.type.chat.short']).toBe('对话');
        expect(tagsRow.querySelectorAll('.sp-tag')[0].textContent).toBe(zhCn['config.model.type.chat.short']);
    });

    test('嵌入模型的类型标签同样放在标签行', () => {
        const panel = createPanel();
        const card = renderCard(panel, {
            alias: 'qwen3-embedding',
            provider_name: 'inferai',
            model_name: 'qwen3-embedding-0.6b',
            model_type: 'embedding'
        });
        const tagsRow = card.querySelector('.sp-model-card-tags');
        const tags = tagsRow.querySelectorAll('.sp-tag');
        expect(tags).toHaveLength(1);
        expect(zhCn['config.model.type.embedding.short']).toBe('嵌入');
        expect(tags[0].textContent).toBe(zhCn['config.model.type.embedding.short']);
    });

    test('标签行样式存在且为可换行的弹性布局', () => {
        const body = ruleBody(panelCss(), '.sp-model-card-tags');
        expect(declaration(body, 'display')).toBe('flex');
        expect(declaration(body, 'flex-wrap')).toBe('wrap');
        expect(declaration(body, 'gap')).toBe('4px');
        expect(declaration(body, 'margin-top')).toBe('4px');
    });
});
