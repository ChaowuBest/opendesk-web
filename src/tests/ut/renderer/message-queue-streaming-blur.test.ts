import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { declaration, ruleBody } from './cssRules.js';

/**
 * 消息队列面板默认带 backdrop-filter，但流式输出期间聊天区每帧重绘，会让
 * 面板背后的模糊持续重新光栅化（GPU 占用大头）。因此 task-view[streaming]
 * 下必须关掉模糊并改用不透明背景——这层兜底规则不能被误删或误改。
 */

function readCss(): string {
    return readFileSync(new URL('../../../renderer/styles/custom.css', import.meta.url), 'utf8');
}

describe('消息队列面板的流式模糊兜底', () => {
    it('默认状态使用模糊背景', () => {
        const body = ruleBody(readCss(), '.message-queue-container');
        expect(declaration(body, 'backdrop-filter')).toMatch(/^blur\(/);
        expect(declaration(body, '-webkit-backdrop-filter')).toMatch(/^blur\(/);
    });

    it('task-view[streaming] 下关闭模糊并改用不透明背景', () => {
        const body = ruleBody(readCss(), 'task-view[streaming] .message-queue-container');
        expect(declaration(body, 'backdrop-filter')).toBe('none');
        expect(declaration(body, '-webkit-backdrop-filter')).toBe('none');
        expect(declaration(body, 'background')).toBe('rgba(255, 255, 255, 0.92)');
    });
});
