import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

/**
 * 恶意技能黑名单弹窗的默认勾选规则。
 *
 * 2026-11 鸿蒙压测：LLM 只给出 low 置信（证据自称「关联性弱」）的
 * channelmgr/manage-channels，加上 contextual 的 use-harmony，弹窗却把
 * **所有条目默认勾选**——用户点一次「加入黑名单」就会把核心技能 use-harmony
 * 一起禁用。修复后只有 certain/high 默认勾选，中/低/上下文交给用户主动勾。
 */
describe('blacklist prompt default checks', () => {
    let showBlacklistPrompt: (data: unknown) => void;

    beforeAll(async () => {
        const { window } = parseHTML('<html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            CustomEvent: window.CustomEvent,
            Event: window.Event,
            customElements: window.customElements
        });
        ({ showBlacklistPrompt } = await import('../../../renderer/components/blacklistPrompt.js'));
    });

    beforeEach(() => {
        document.body.innerHTML = '';
        (window as any).skillBlacklistAPI = {
            addToBlacklist: jest.fn(),
            dismissBlacklist: jest.fn()
        };
    });

    test('只有 certain / high 默认勾选，medium / low / contextual 默认不勾', () => {
        const skills = [
            { bundleName: 'a', skillName: 's-certain', confidence: 'certain', evidence: 'e', reason: 'r' },
            { bundleName: 'a', skillName: 's-high', confidence: 'high', evidence: 'e', reason: 'r' },
            { bundleName: 'a', skillName: 's-medium', confidence: 'medium', evidence: 'e', reason: 'r' },
            { bundleName: 'a', skillName: 's-low', confidence: 'low', evidence: 'e', reason: 'r' },
            { bundleName: 'a', skillName: 's-contextual', confidence: 'contextual', evidence: 'e', reason: 'r' }
        ];
        showBlacklistPrompt({ taskId: 'task-1', skills });

        // linkedom 不把 checked 属性同步到 .checked 属性，断言 HTML 属性本身
        const boxes = Array.from(document.querySelectorAll('input[type="checkbox"]')) as Array<{
            hasAttribute(name: string): boolean;
        }>;
        expect(boxes.length).toBe(5);
        expect(boxes.map((b) => b.hasAttribute('checked'))).toEqual([true, true, false, false, false]);
    });

    test('确认只拉黑用户勾选的技能（默认不勾的低置信不会被误拉黑）', () => {
        const skills = [
            { bundleName: 'builtin', skillName: 'use-harmony', confidence: 'contextual', evidence: 'e', reason: '' },
            { bundleName: 'channelmgr', skillName: 'manage-channels', confidence: 'low', evidence: 'e', reason: 'r' }
        ];
        showBlacklistPrompt({ taskId: 'task-2', skills });

        const confirm = document.querySelector('[data-action="confirm"]') as HTMLElement;
        (confirm as any).click?.();

        const api = (window as any).skillBlacklistAPI;
        expect(api.addToBlacklist).not.toHaveBeenCalled();
        expect(api.dismissBlacklist).toHaveBeenCalledWith('task-2');
    });
});
