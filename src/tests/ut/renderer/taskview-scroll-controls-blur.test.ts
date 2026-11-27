import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { declaration, ruleBodiesIncluding, ruleBody } from './cssRules.js';

/**
 * 对话界面的悬浮控件不能使用 backdrop-filter 叠加在流式重绘的聊天区上方：
 * 背景每帧变化会让模糊层持续重新光栅化。实测同一流式负载下，滚动控制条的
 * blur(4px) 让 GPU 进程占用从 6.8% 升到 8.7%（+28% 相对），视觉收益近乎为零。
 *
 * 该测试锁定两件事：
 * 1. #taskview-scroll-controls 的渲染模板与样式表都不再使用 backdrop-filter；
 * 2. 容器的背景/高度由 CSS 规则统一提供，不在模板里重复内联。
 */

function readSource(relPath: string): string {
    return readFileSync(new URL(relPath, import.meta.url), 'utf8');
}

describe('滚动控制条不使用 backdrop-filter', () => {
    it('taskview.js 中所有 #taskview-scroll-controls 标签都不含 backdrop-filter', () => {
        const source = readSource('../../../renderer/components/taskview.js');
        const tags = [...source.matchAll(/<div\b[^>]*id="taskview-scroll-controls"[^>]*>/g)].map((m) => m[0]);
        expect(tags.length).toBeGreaterThanOrEqual(2);
        for (const tag of tags) {
            expect(tag).not.toMatch(/backdrop-filter/i);
        }
    });

    it('custom.css 中任何命中 #taskview-scroll-controls 的规则都不含 backdrop-filter', () => {
        const css = readSource('../../../renderer/styles/custom.css');
        const bodies = ruleBodiesIncluding(css, '#taskview-scroll-controls');
        // 规则必须存在，否则下面的"禁止出现"断言会恒真
        expect(bodies.length).toBeGreaterThan(0);
        for (const body of bodies) {
            expect(body).not.toMatch(/backdrop-filter/i);
        }
    });

    it('容器背景与高度由 CSS 规则统一提供，模板不再内联', () => {
        const css = readSource('../../../renderer/styles/custom.css');
        const body = ruleBody(css, '#taskview-scroll-controls');
        expect(declaration(body, 'background')).toBe('rgba(120, 140, 170, 0.94)');
        expect(declaration(body, 'height')).toBe('2rem');

        const source = readSource('../../../renderer/components/taskview.js');
        for (const tag of source.matchAll(/<div\b[^>]*id="taskview-scroll-controls"[^>]*>/g)) {
            // 只禁背景/高度这类静态观感属性内联：动态内联（transform 等）仍有合理用途
            expect(tag[0]).not.toMatch(/style="[^"]*(?:background|height)\s*:/i);
        }
    });
});
