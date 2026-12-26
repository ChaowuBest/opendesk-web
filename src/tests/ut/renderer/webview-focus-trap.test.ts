/**
 * BROWSER_FOCUS_TRAP_SCRIPT 的执行级测试：首尾边界 Tab 循环经由共享的
 * __odFocus/__odDeepActive 完成（该脚本由 webview preload 注入 guest 页面）。
 */
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { BROWSER_FOCUS_TRAP_SCRIPT } from '../../../renderer/webviewScripts.js';

interface TrapEnv {
    first: any;
    last: any;
    focused: any[];
    timeline: string[];
    setActive: (el: any) => void;
    pressTab: (shiftKey: boolean) => { prevented: boolean };
}

class StubEvent {
    type: string;
    bubbles: boolean;
    relatedTarget: unknown;
    constructor(type: string, init?: { bubbles?: boolean; relatedTarget?: unknown }) {
        this.type = type;
        this.bubbles = !!init?.bubbles;
        this.relatedTarget = init?.relatedTarget ?? null;
    }
}

function buildTrapEnv(): TrapEnv {
    const { document } = parseHTML(
        '<html><body><button id="first">a</button><button id="last">b</button></body></html>'
    );
    const first = document.getElementById('first')!;
    const last = document.getElementById('last')!;
    const focused: any[] = [];
    const timeline: string[] = [];
    let active: any = last;

    Object.defineProperty(document, 'activeElement', {
        get: () => active,
        configurable: true
    });

    for (const el of [first, last]) {
        // linkedom 的 tabIndex 赋值不生效（读回恒为 -1），用 defineProperty 覆盖
        Object.defineProperty(el, 'tabIndex', { value: 0, configurable: true });
        (el as any).getClientRects = () => [{}];
        // linkedom 的元素不接受外来 Event 实例，dispatchEvent 只记录事件类型
        (el as any).dispatchEvent = (ev: any) => {
            timeline.push(ev.type);
            return true;
        };
        (el as any).focus = () => {
            active = el;
            focused.push(el);
        };
    }

    const keydown: Array<(ev: any) => void> = [];
    const fakeWindow = {
        addEventListener: (type: string, fn: any) => {
            if (type === 'keydown') keydown.push(fn);
        },
        getComputedStyle: () => ({ display: 'block', visibility: 'visible' })
    };

    vm.runInNewContext(BROWSER_FOCUS_TRAP_SCRIPT, {
        window: fakeWindow,
        document,
        Node: { ELEMENT_NODE: 1 },
        FocusEvent: StubEvent,
        Event: StubEvent
    });

    return {
        first,
        last,
        focused,
        timeline,
        setActive: (el: any) => {
            active = el;
        },
        pressTab: (shiftKey: boolean) => {
            const ev: any = {
                key: 'Tab',
                shiftKey,
                ctrlKey: false,
                metaKey: false,
                altKey: false,
                defaultPrevented: false,
                prevented: false,
                preventDefault() {
                    this.prevented = true;
                    this.defaultPrevented = true;
                },
                stopPropagation() {
                    /* noop */
                }
            };
            for (const fn of keydown) fn(ev);
            return { prevented: ev.prevented };
        }
    };
}

describe('BROWSER_FOCUS_TRAP_SCRIPT', () => {
    test('最后一个可聚焦元素上按 Tab 会循环到第一个并聚焦', () => {
        const env = buildTrapEnv();
        env.setActive(env.last);

        const ev = env.pressTab(false);

        expect(ev.prevented).toBe(true);
        expect(env.focused).toEqual([env.first]);
    });

    test('第一个可聚焦元素上按 Shift+Tab 会循环到最后一个', () => {
        const env = buildTrapEnv();
        env.setActive(env.first);

        const ev = env.pressTab(true);

        expect(ev.prevented).toBe(true);
        expect(env.focused).toEqual([env.last]);
    });

    test('内部 Tab 交给浏览器原生行为（不 preventDefault、不自己聚焦）', () => {
        const env = buildTrapEnv();
        env.setActive(env.first);

        const ev = env.pressTab(false);

        expect(ev.prevented).toBe(false);
        expect(env.focused).toHaveLength(0);
    });

    test('首尾循环走共享 __odFocus：焦点已移动但无原生 focus 事件时补发 focus/focusin', () => {
        const env = buildTrapEnv();
        env.setActive(env.last);

        env.pressTab(false);

        expect(env.focused).toEqual([env.first]);
        expect(env.timeline).toEqual(expect.arrayContaining(['focus', 'focusin']));
    });
});
