import { beforeAll, describe, expect, test } from '@jest/globals';
import { setupTodoWidget, todo } from './helpers/todo-widget.js';

describe('automation content textarea sizing', () => {
    const { window, widgetFor } = setupTodoWidget();

    beforeAll(() => {
        Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', {
            get() {
                if (this.tagName === 'TEXTAREA') return parseFloat(this.style.height) || 56;
                const content = this.querySelector('#tm-edit-content');
                return this.classList.contains('tm-edit-field') && content ? content.offsetHeight + 22 : 0;
            },
            configurable: true
        });
        Object.defineProperty(window.HTMLTextAreaElement.prototype, 'clientHeight', {
            get() {
                return this.offsetHeight - 2;
            },
            configurable: true
        });
        Object.defineProperty(window.HTMLTextAreaElement.prototype, 'scrollHeight', {
            get() {
                return this.value.split('\n').length * 20 + 18;
            },
            configurable: true
        });
    });

    async function editor(content = 'One line', initialHeight = 600) {
        const plan = todo({ type: 'scheduled', triggerAt: '2030-01-01T09:00:00.000Z', timezone: 'UTC' }, { content });
        const widget = widgetFor(plan);
        const frame = widget.querySelector('.config');
        const height = initialHeight;
        Object.defineProperty(frame, 'clientHeight', { get: () => height, configurable: true });
        await widget._enterEditMode(plan);
        const textarea = widget.querySelector('#tm-edit-content');
        return { widget, plan, frame, textarea };
    }

    function type(textarea: HTMLTextAreaElement, lines: number) {
        textarea.value = Array.from({ length: lines }, () => 'Report line').join('\n');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }

    test('sizes existing multiline content immediately, including its borders', async () => {
        const { textarea } = await editor('First\nSecond\nThird');
        expect(textarea.getAttribute('rows')).toBe('1');
        expect(textarea.style.height).toBe('80px');
        expect(textarea.style.maxHeight).toBe('240px');
    });

    test('grows while typing, caps long content, and shrinks after deleting lines', async () => {
        const { textarea } = await editor();
        expect(textarea.style.height).toBe('56px');
        type(textarea, 4);
        expect(textarea.style.height).toBe('100px');
        type(textarea, 40);
        expect(textarea.style.height).toBe('240px');
        type(textarea, 1);
        expect(textarea.style.height).toBe('56px');
    });

    test('freezes the field during measurement and restores its previous minimum height', async () => {
        const { textarea, frame } = await editor();
        const field = textarea.closest('.tm-edit-field');
        field.style.minHeight = '12px';
        frame.scrollTop = 420;
        Object.defineProperty(textarea, 'scrollHeight', {
            get() {
                expect(field.style.minHeight).toBe('78px');
                expect(textarea.style.height).toBe('auto');
                return 118;
            },
            configurable: true
        });
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        expect(textarea.style.height).toBe('120px');
        expect(field.style.minHeight).toBe('12px');
        expect(frame.scrollTop).toBe(420);
    });
});
