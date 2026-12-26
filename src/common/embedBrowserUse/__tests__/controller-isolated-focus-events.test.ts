/**
 * Regression tests for focus-dependent interactions on unfocused webview guests.
 *
 * In an unfocused <webview> guest, el.focus() only moves document.activeElement
 * without dispatching focus/focusin (Chromium skips focus events for
 * non-activated documents). Pages that open dropdowns from React onFocus
 * (e.g. 高德地图出发点建议列表) therefore never reacted to isolated clicks/typing.
 * The isolated click/type scripts route all in-page focusing through __odFocus,
 * which re-dispatches focus/focusin (and blur/focusout on the previously active
 * element) when native focus events did not fire.
 */
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { BrowserController, type BrowserScriptGenerators } from '../main';
import { jest } from '@jest/globals';

const mockScriptGen: BrowserScriptGenerators = { beforeCallRenderer: [] };

const FOCUS_EVENT_TYPES = ['blur', 'focusout', 'focus', 'focusin'];

const INPUT_HTML = `
<html><body>
<input data-od-ref="e1" placeholder="请输入起点">
</body></html>`;

const EDITOR_HTML = `
<html><body>
<pre data-od-ref="e1" contenteditable="true" spellcheck="false"></pre>
</body></html>`;

interface Rec {
    events: Array<{ el: Element; type: string; bubbles: boolean; relatedTarget: Element | null }>;
    timeline: string[];
    doc: Document;
    active: { value: Element | null };
    inputValue: () => string;
}

interface SandboxOptions {
    /** false 时模拟未聚焦 guest：el.focus() 只改 activeElement，不派发 focus */
    dispatchNativeFocusEvents: boolean;
    /** true 时模拟 shadow root 内元素：document.activeElement 是 shadow 宿主 */
    shadowHost?: boolean;
    /** 初始焦点归属：'prev' 为另一元素持有（默认），'target' 为元素已聚焦 */
    initialActive?: 'prev' | 'target';
    /** false 时 el.focus() 不移动焦点（模拟不可聚焦元素） */
    focusable?: boolean;
    /** true 时模拟页面提前在目标元素上注册了截断传播的 focus 监听 */
    pageFocusInterceptor?: boolean;
}

/**
 * Run a generated isolated script against a DOM where document.activeElement
 * is tracked and el.focus() can be made to "lose" its focus events (unfocused
 * guest simulation).
 */
function runInSandbox(script: string, markup: string, opts: SandboxOptions): Rec {
    const { document } = parseHTML(markup);
    const target = document.querySelector('[data-od-ref="e1"]') as HTMLElement & {
        focus?: (o?: unknown) => void;
    };
    const prev = document.createElement('button');
    document.body.appendChild(prev);
    // 模拟 shadow 宿主：document.activeElement 指向它，深层焦点在 shadowRoot.activeElement
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadowActive: { value: Element | null } = { value: null };
    if (opts.shadowHost) {
        Object.defineProperty(host, 'shadowRoot', {
            get: () => ({ activeElement: shadowActive.value }),
            configurable: true
        });
    }

    const active: { value: Element | null } = { value: opts.initialActive === 'target' ? target : prev };
    Object.defineProperty(document, 'activeElement', {
        get: () => active.value,
        configurable: true
    });

    let inputValue = '';
    const rec: Rec = {
        events: [],
        timeline: [],
        doc: document,
        active,
        inputValue: () => inputValue
    };

    // document 捕获监听（__odFocus 的原生 focus 探针）
    const docListeners = new Map<string, Set<(ev: any) => void>>();
    const origDocAdd = document.addEventListener.bind(document);
    const origDocRemove = document.removeEventListener.bind(document);
    (document as any).addEventListener = (type: string, fn: any, capture?: any) => {
        if (capture) {
            if (!docListeners.has(type)) docListeners.set(type, new Set());
            docListeners.get(type)!.add(fn);
        }
        return origDocAdd(type as any, fn, capture as any);
    };
    (document as any).removeEventListener = (type: string, fn: any, capture?: any) => {
        if (capture) docListeners.get(type)?.delete(fn);
        return origDocRemove(type as any, fn, capture as any);
    };

    const spyDispatch = (el: Element) => {
        const listeners = new Map<string, Set<(ev: any) => void>>();
        const origAdd = el.addEventListener?.bind(el);
        const origRemove = el.removeEventListener?.bind(el);
        el.addEventListener = ((type: string, fn: any) => {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type)!.add(fn);
            return origAdd ? origAdd(type, fn as any) : undefined;
        }) as any;
        el.removeEventListener = ((type: string, fn: any) => {
            listeners.get(type)?.delete(fn);
            return origRemove ? origRemove(type, fn as any) : undefined;
        }) as any;
        el.dispatchEvent = ((ev: any) => {
            rec.events.push({
                el,
                type: ev.type,
                bubbles: !!ev.bubbles,
                relatedTarget: ev.relatedTarget ?? null
            });
            rec.timeline.push(ev.type);
            // 捕获阶段：document 监听先于目标自身监听（与浏览器一致）
            for (const fn of docListeners.get(ev.type) || []) {
                try {
                    fn.call(document, ev);
                    if (ev.immediateStopped) break;
                } catch {
                    /* 忽略监听器异常 */
                }
            }
            // 只在本元素上模拟监听器派发（足够覆盖 addEventListener('focus') 探测）
            for (const fn of listeners.get(ev.type) || []) {
                try {
                    fn.call(el, ev);
                    if (ev.immediateStopped) break;
                } catch {
                    /* 忽略监听器异常 */
                }
            }
            return true;
        }) as any;
    };
    spyDispatch(target);
    spyDispatch(prev);
    spyDispatch(host);

    class StubEvent {
        type: string;
        bubbles: boolean;
        relatedTarget: Element | null;
        immediateStopped = false;
        constructor(type: string, init?: { bubbles?: boolean; relatedTarget?: Element | null }) {
            this.type = type;
            this.bubbles = !!init?.bubbles;
            this.relatedTarget = init?.relatedTarget ?? null;
        }
        stopPropagation() {
            /* 只关心同元素上的截断 */
        }
        stopImmediatePropagation() {
            this.immediateStopped = true;
        }
    }

    target.focus = () => {
        if (opts.focusable === false) return;
        if (opts.shadowHost) {
            shadowActive.value = target;
            active.value = host;
        } else {
            active.value = target;
        }
        if (opts.dispatchNativeFocusEvents) {
            target.dispatchEvent(new StubEvent('focus', { bubbles: false }));
        }
    };

    // React 受控组件通过 prototype 上的 value setter 赋值，测试里桥接到元素自身
    Object.defineProperty(target, 'value', {
        configurable: true,
        get: () => inputValue,
        set: (v: unknown) => {
            inputValue = String(v);
        }
    });
    class StubValueControl {}
    Object.defineProperty(StubValueControl.prototype, 'value', {
        configurable: true,
        get() {
            return undefined;
        },
        set(v: unknown) {
            this.value = v;
        }
    });

    const docAny = document as unknown as {
        execCommand?: (cmd: string, ui?: boolean, value?: unknown) => boolean;
    };
    docAny.execCommand = (cmd) => {
        rec.timeline.push(`exec:${cmd}`);
        return true;
    };

    if (opts.pageFocusInterceptor) {
        // 页面在脚本执行前就注册了会截断传播的 focus 监听（注册顺序早于探针）。
        // 真实监听器经由 spyDispatch 的 listeners 表派发。
        target.addEventListener('focus', (ev: any) => {
            ev.stopImmediatePropagation();
        });
    }

    vm.runInNewContext(script, {
        document,
        window: {},
        MouseEvent: StubEvent,
        FocusEvent: StubEvent,
        KeyboardEvent: StubEvent,
        Event: StubEvent,
        HTMLInputElement: StubValueControl,
        HTMLTextAreaElement: StubValueControl
    });

    return rec;
}

function makeSession(evals: string[]) {
    const session: any = {
        webContentsId: 5,
        webContents: { focus: jest.fn() },
        isHealthy: jest.fn(async () => true),
        waitForPageReady: jest.fn(async () => {}),
        waitForDOMStable: jest.fn(async () => {}),
        ensureDialogHandling: jest.fn(async () => {}),
        takeLastDialog: jest.fn(() => null),
        send: jest.fn(async (method: string, params: any) => {
            const expr = params?.expression || '';
            if (expr) evals.push(expr);
            if (method !== 'Runtime.evaluate') return {};
            if (expr.includes('element-locked')) return { result: { value: 'ok' } };
            if (expr.includes('mousedown')) {
                return { result: { value: JSON.stringify({ tag: 'input', text: '' }) } };
            }
            if (expr.includes('scrollY')) {
                return {
                    result: {
                        value: JSON.stringify({
                            url: 'https://ditu.amap.com/ssr/dir',
                            title: '路线规划',
                            scrollY: 0,
                            scrollHeight: 900,
                            viewportHeight: 800
                        })
                    }
                };
            }
            return { result: { value: undefined } };
        })
    };
    return session;
}

function makeCtrl(session: any) {
    const win = {
        isDestroyed: () => false,
        focus: jest.fn(),
        webContents: {
            executeJavaScript: jest.fn(async (script: string) => {
                if (script.includes('browserHasActiveWebviewFocus')) return { result: false };
                return { result: null };
            })
        }
    };
    const ctrl = new BrowserController('t-isolated-focus', win as any, mockScriptGen);
    (ctrl as any)._actionPollIntervalMs = 1;
    (ctrl as any)._actionDetectWindowMs = 60;
    (ctrl as any).requireCDP = jest.fn(async () => session);
    (ctrl as any).getCDPSession = jest.fn(async () => session);
    return ctrl;
}

async function isolatedClickScript(target: string): Promise<string> {
    const evals: string[] = [];
    const ctrl = makeCtrl(makeSession(evals));
    await ctrl.click(target);
    const script = evals.find((e) => e.includes(`__odFindRef('${target}')`) && e.includes('mousedown'));
    expect(script).toBeTruthy();
    return script!;
}

async function isolatedTypeScripts(target: string, text: string): Promise<string[]> {
    const evals: string[] = [];
    const ctrl = makeCtrl(makeSession(evals));
    await ctrl.type(target, text, { clearFirst: true });
    // 清空脚本（setValueExpr）与写入脚本都带 value setter 探测；readback 等只读脚本
    // 虽然也引用目标元素，但不会触发焦点事件，不能混入断言。
    const scripts = evals.filter(
        (e) =>
            e.includes(`__odFindRef('${target}')`) &&
            e.includes('Object.getOwnPropertyDescriptor') &&
            e.includes('isContentEditable')
    );
    // 至少包含清空脚本与写入脚本
    expect(scripts.length).toBeGreaterThanOrEqual(2);
    return scripts;
}

describe('isolated click preserves focus semantics in unfocused webview guests', () => {
    test('re-dispatches focus/focusin when el.focus() fired no native focus event', async () => {
        const script = await isolatedClickScript('e1');
        const rec = runInSandbox(script, INPUT_HTML, { dispatchNativeFocusEvents: false });

        // 旧 activeElement 收到 blur/focusout，目标收到 focus/focusin
        expect(rec.timeline).toEqual(expect.arrayContaining(['blur', 'focusout', 'focus', 'focusin']));
        // 焦点事件必须先于鼠标事件（页面在 focus 里开下拉，点击不应先落空）
        expect(rec.timeline.indexOf('focusin')).toBeGreaterThanOrEqual(0);
        expect(rec.timeline.indexOf('focusin')).toBeLessThan(rec.timeline.indexOf('mousedown'));

        const target = rec.doc.querySelector('[data-od-ref="e1"]')!;
        const focusIn = rec.events.find((e) => e.type === 'focusin')!;
        expect(focusIn.el).toBe(target);
        expect(focusIn.bubbles).toBe(true);
    });

    test('does not duplicate focus events when the document is focused normally', async () => {
        const script = await isolatedClickScript('e1');
        const rec = runInSandbox(script, INPUT_HTML, { dispatchNativeFocusEvents: true });

        expect(rec.timeline.filter((t) => t === 'focus')).toHaveLength(1);
        expect(rec.timeline.filter((t) => t === 'focusin')).toHaveLength(0);
        expect(rec.timeline).toEqual(expect.arrayContaining(['mousedown', 'mouseup', 'click']));
    });
});

describe('isolated type preserves focus semantics in unfocused webview guests', () => {
    test('typing into an INPUT focuses it and re-dispatches focus/focusin before input', async () => {
        const scripts = await isolatedTypeScripts('e1', '北京西站');

        for (const script of scripts) {
            const rec = runInSandbox(script, INPUT_HTML, { dispatchNativeFocusEvents: false });
            expect(rec.timeline).toEqual(expect.arrayContaining(['focus', 'focusin', 'input']));
            expect(rec.timeline.indexOf('focusin')).toBeLessThan(rec.timeline.indexOf('input'));
        }

        const inserted = runInSandbox(scripts[scripts.length - 1], INPUT_HTML, {
            dispatchNativeFocusEvents: false
        });
        expect(inserted.inputValue()).toBe('北京西站');
    });

    test('typing into a contenteditable editor re-dispatches focus/focusin before editing', async () => {
        const scripts = await isolatedTypeScripts('e1', '你好');

        for (const script of scripts) {
            const rec = runInSandbox(script, EDITOR_HTML, { dispatchNativeFocusEvents: false });
            expect(rec.timeline).toEqual(expect.arrayContaining(['focus', 'focusin']));
            const editIdx = rec.timeline.findIndex((t) => t.startsWith('exec:'));
            expect(editIdx).toBeGreaterThanOrEqual(0);
            expect(rec.timeline.indexOf('focusin')).toBeLessThan(editIdx);
        }
    });

    test('typing does not duplicate focus events when the document is focused normally', async () => {
        const scripts = await isolatedTypeScripts('e1', '你好');
        const rec = runInSandbox(scripts[scripts.length - 1], EDITOR_HTML, {
            dispatchNativeFocusEvents: true
        });
        expect(rec.timeline.filter((t) => t === 'focus')).toHaveLength(1);
        expect(rec.timeline.filter((t) => t === 'focusin')).toHaveLength(0);
    });
});

describe('__odFocus focus accounting edge cases', () => {
    test('shadow root 内元素（document.activeElement 是宿主）仍然补发 focus/focusin', async () => {
        const script = await isolatedClickScript('e1');
        const rec = runInSandbox(script, INPUT_HTML, { dispatchNativeFocusEvents: false, shadowHost: true });

        const target = rec.doc.querySelector('[data-od-ref="e1"]')!;
        const focusIn = rec.events.find((e) => e.type === 'focusin')!;
        expect(focusIn.el).toBe(target);
        expect(focusIn.bubbles).toBe(true);
        // 焦点事件先于鼠标事件（页面在 focus 里开下拉）
        expect(rec.timeline.indexOf('focusin')).toBeLessThan(rec.timeline.indexOf('mousedown'));
    });

    test('shadow root 内输入框打字时补发 focus/focusin 且先于 input', async () => {
        const scripts = await isolatedTypeScripts('e1', '北京西站');
        for (const script of scripts) {
            const rec = runInSandbox(script, INPUT_HTML, {
                dispatchNativeFocusEvents: false,
                shadowHost: true
            });
            expect(rec.timeline).toEqual(expect.arrayContaining(['focus', 'focusin', 'input']));
            expect(rec.timeline.indexOf('focusin')).toBeLessThan(rec.timeline.indexOf('input'));
        }
    });

    test('目标已是 activeElement 时不重复派发焦点事件', async () => {
        const script = await isolatedClickScript('e1');
        const rec = runInSandbox(script, INPUT_HTML, {
            dispatchNativeFocusEvents: false,
            initialActive: 'target'
        });

        expect(rec.timeline.filter((t) => FOCUS_EVENT_TYPES.includes(t))).toHaveLength(0);
        expect(rec.timeline).toEqual(expect.arrayContaining(['mousedown', 'mouseup', 'click']));
    });

    test('不可聚焦目标不派发任何焦点事件', async () => {
        const script = await isolatedClickScript('e1');
        const rec = runInSandbox(script, INPUT_HTML, { dispatchNativeFocusEvents: false, focusable: false });

        expect(rec.timeline.filter((t) => FOCUS_EVENT_TYPES.includes(t))).toHaveLength(0);
        expect(rec.timeline).toEqual(expect.arrayContaining(['mousedown', 'mouseup', 'click']));
    });

    test('补发事件带 relatedTarget：blur/focusout 指向新焦点，focus/focusin 指向旧焦点', async () => {
        const script = await isolatedClickScript('e1');
        const rec = runInSandbox(script, INPUT_HTML, { dispatchNativeFocusEvents: false });

        const target = rec.doc.querySelector('[data-od-ref="e1"]')!;
        const prev = rec.doc.querySelector('button')!;
        const focusIn = rec.events.find((e) => e.type === 'focusin')!;
        const focusout = rec.events.find((e) => e.type === 'focusout')!;
        expect(focusIn.relatedTarget).toBe(prev);
        expect(focusout.el).toBe(prev);
        expect(focusout.relatedTarget).toBe(target);
    });

    test('页面在目标元素上截断 focus 传播时，document 捕获探针仍能探到原生 focus', async () => {
        const script = await isolatedClickScript('e1');
        const rec = runInSandbox(script, INPUT_HTML, {
            dispatchNativeFocusEvents: true,
            pageFocusInterceptor: true
        });

        // 原生 focus 只到达一次，且不会误判为未派发而补发 focusin
        expect(rec.timeline.filter((t) => t === 'focus')).toHaveLength(1);
        expect(rec.timeline.filter((t) => t === 'focusin')).toHaveLength(0);
    });
});
