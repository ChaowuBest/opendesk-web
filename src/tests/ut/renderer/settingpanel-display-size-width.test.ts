import { beforeAll, describe, expect, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { createRendererTranslator } from '../../../renderer/locale.ts';

/**
 * 回归背景：显示大小的数字输入框曾被写死 width:52px，三位数（如 100/200）被截断。
 *
 * 在真实 Chromium 中实测，截断的根因不是「宽度不够放三位数字」——数字本身只有约 21px，
 * 而是 number input 自带的 spinner（上下箭头）占位：52px 时内容盒只剩 31px，滚动宽度
 * 56px 超出可视宽度 51px，末位被切掉；把 spinner 保留、宽度提到 60px 即可完整显示。
 *
 * 同时输入框不能随网格列无限伸展：它只用于输入两位到三位百分比，拉宽后配合
 * text-align:right 会让数字飘到右侧、左侧留下大片空白。因此固定基础宽度、仅在
 * 列过窄时允许收缩。
 *
 * 注意：linkedom 没有布局引擎，这里只能校验内联样式契约，无法验证真实渲染结果；
 * 具体像素结论来自 Electron(Chromium) 实测。
 */

describe('设置页显示大小输入框宽度', () => {
    let window: any;
    let document: any;

    beforeAll(async () => {
        const parsed = parseHTML('<!doctype html><html><body></body></html>');
        window = parsed.window;
        document = window.document;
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
            value: { languages: ['zh-CN'], language: 'zh-CN', platform: 'Win32' },
            configurable: true
        });

        await import('../../../renderer/components/settingpanel.js');
    });

    function renderGeneral() {
        const panel = document.createElement('setting-panel') as any;
        panel.currentData = {
            locale: 'zh-CN',
            resolved_locale: 'zh-CN',
            gui_config: { scale_factor: 1 },
            debug: {},
            environ: {},
            applications: {},
            network_config: {},
            providers: [],
            models: []
        };
        panel.gatewayHostOptions = [];
        panel.supportedShells = [];
        panel.providerTemplates = [];
        panel.appVersion = '0.0.0';
        panel.updateState = { status: 'idle' };
        panel._t = createRendererTranslator(panel.currentData);
        panel.innerHTML = `<div id="tab-general">${panel.renderGeneralSection()}</div>`;
        return panel;
    }

    /** 把内联样式解析成 属性名 -> 值 的映射，避免用正则匹配字符串位置（如 width 与 min-width 的前缀混淆） */
    function parseInlineStyle(element: any): Map<string, string> {
        const declarations = new Map<string, string>();
        for (const declaration of (element.getAttribute('style') ?? '').split(';')) {
            const separator = declaration.indexOf(':');
            if (separator === -1) continue;
            declarations.set(declaration.slice(0, separator).trim(), declaration.slice(separator + 1).trim());
        }
        return declarations;
    }

    /** 解析 flex 简写（flex: <grow> <shrink> <basis> 或单值） */
    function parseFlex(value: string): { grow: string; shrink: string; basis: string } {
        const parts = value.trim().split(/\s+/);
        return { grow: parts[0] ?? '', shrink: parts[1] ?? '', basis: parts[2] ?? '' };
    }

    test('输入框不写死固定宽度，也不随列无限伸展', () => {
        const input = renderGeneral().querySelector('#scale-factor-input');
        const declarations = parseInlineStyle(input);
        // 精确校验 width 声明本身，而不是匹配子串：min-width 含 "width:" 但语义不同
        expect(declarations.has('width')).toBe(false);

        const flex = parseFlex(declarations.get('flex') ?? '');
        // grow 必须为 0：flex:1 会把输入框拉到数百 px，数字右对齐后左侧留大片空白
        expect(flex.grow).toBe('0');
        // 允许收缩，窄列时让位给 "%" 与快捷键提示
        expect(flex.shrink).toBe('1');
    });

    test('基础宽度不低于 60px，窄列收缩下限不低于 60px', () => {
        const input = renderGeneral().querySelector('#scale-factor-input');
        const declarations = parseInlineStyle(input);
        const basis = Number(/^(\d+)px$/.exec(parseFlex(declarations.get('flex') ?? '').basis)?.[1] ?? 0);
        const minWidth = Number(/^(\d+)px$/.exec(declarations.get('min-width') ?? '')?.[1] ?? 0);

        // Chromium 实测：保留 spinner 时 56px 仍差 1px 截断，60px 起完整；52px 是原来的 bug 宽度
        expect(basis).toBeGreaterThanOrEqual(60);
        expect(minWidth).toBeGreaterThanOrEqual(60);
        // 收缩下限不能超过基础宽度，否则 flex-shrink 不再起作用
        expect(minWidth).toBeLessThanOrEqual(basis);
        // 也不该无限放大：宽度超出三位数所需太多只是浪费横向空间
        expect(basis).toBeLessThanOrEqual(96);
    });

    test('包裹容器伸展并裁剪溢出，右侧快捷键提示保持可见且不被挤压', () => {
        const panel = renderGeneral();
        const input = panel.querySelector('#scale-factor-input');
        const fieldGroup = input.parentElement;
        const row = fieldGroup.parentElement;

        const fieldGroupStyle = parseInlineStyle(fieldGroup);
        expect(parseFlex(fieldGroupStyle.get('flex') ?? '').grow).toBe('1');
        // 列窄到放不下 min-width 时裁剪，避免输入框溢出后盖住 % 与右侧提示
        expect(fieldGroupStyle.get('overflow')).toBe('hidden');

        const hint = row.children[1];
        expect(hint.querySelectorAll('kbd')).toHaveLength(2);
        expect(parseInlineStyle(hint).get('flex-shrink')).toBe('0');
    });
});
