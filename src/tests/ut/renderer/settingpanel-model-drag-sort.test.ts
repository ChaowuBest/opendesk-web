import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import { parseHTML } from 'linkedom';
import { createRendererTranslator } from '../../../renderer/locale.ts';
import { declaration, ruleBodiesIncluding, ruleBody } from './cssRules.js';

const settingPanelCss = fs.readFileSync(new URL('../../../renderer/styles/settingpanel.css', import.meta.url), 'utf8');
const panelCss = () => settingPanelCss;

describe('setting-panel model drag sort', () => {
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

    function createPanel(models: any[], providers: any[] = []) {
        const panel = document.createElement('setting-panel') as any;
        panel.currentData = {
            locale: 'zh-CN',
            resolved_locale: 'zh-CN',
            gui_config: {},
            applications: {},
            providers,
            models
        };
        panel.appVersion = '0.4.4';
        panel._t = createRendererTranslator(panel.currentData);
        panel.scheduleSave = jest.fn();
        panel._saveModelOrder = jest.fn();
        window.notificationAPI = { sendNotification: jest.fn() };
        return panel;
    }

    function model(alias: string, providerName = 'openai') {
        return { alias, provider_name: providerName, model_name: alias, model_type: 'chat' };
    }

    function renderPanel(panel: any) {
        panel.innerHTML = `<div id="tab-models">${panel.renderModelsSection()}</div>`;
    }

    function cardOrder(panel: any): string[] {
        return Array.from(panel.querySelectorAll('.sp-model-card')).map((card: any) => card.dataset.modelAlias);
    }

    function dispatchPointer(target: any, type: string, init: Record<string, any> = {}) {
        const event = new window.Event(type, { bubbles: true, cancelable: true });
        Object.assign(event, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 0, clientY: 0, ...init });
        target.dispatchEvent(event);
        return event;
    }

    test('model cards are dragged as a whole, without a drag handle', () => {
        const panel = createPanel([model('alpha'), model('beta')]);
        renderPanel(panel);

        const cards = Array.from(panel.querySelectorAll('.sp-model-card')) as any[];
        expect(cards).toHaveLength(2);
        expect(cards.map((card) => card.dataset.modelAlias)).toEqual(['alpha', 'beta']);
        // 整卡按住拖动：没有手柄，卡片也不是原生 HTML5 拖拽源
        expect(cards.every((card) => !card.hasAttribute('draggable'))).toBe(true);
        expect(panel.querySelector('.sp-model-drag-handle')).toBeNull();
        // 触摸长按满环后才进入拖动（圆环动画由 touchLongPressScript 提供），
        // 卡片上的按钮区域不参与长按
        expect(cards.every((card) => card.getAttribute('data-od-longpress-drag') === '1')).toBe(true);
        expect(cards.every((card) => !card.hasAttribute('data-od-no-longpress'))).toBe(true);
        expect(
            cards.every((card) => card.querySelector('.sp-card-actions')?.getAttribute('data-od-no-longpress') === '1')
        ).toBe(true);
    });

    test('_commitModelOrder rewrites models order to match rendered DOM order', () => {
        const panel = createPanel([model('alpha'), model('beta'), model('gamma')]);
        renderPanel(panel);

        const list = panel.querySelector('#model-list');
        list.insertBefore(list.querySelector('[data-model-alias="gamma"]'), list.firstChild);

        expect(cardOrder(panel)).toEqual(['gamma', 'alpha', 'beta']);
        expect(panel._commitModelOrder()).toBe(true);
        expect(panel.currentData.models.map((m: any) => m.alias)).toEqual(['gamma', 'alpha', 'beta']);
    });

    test('_commitModelOrder keeps hidden OAuth models in their original slots', () => {
        // copilot 是 auth_provider，其模型不在「模型配置」列表里渲染；
        // 重排可见模型时不能把它挤走，只能替换可见模型占用的槽位。
        const providers = [{ name: 'copilot', provider_type: 'openai', base_url: 'https://x', auth_provider: true }];
        const panel = createPanel([model('alpha'), model('copilot-model', 'copilot'), model('beta')], providers);
        renderPanel(panel);

        expect(cardOrder(panel)).toEqual(['alpha', 'beta']);
        const list = panel.querySelector('#model-list');
        list.insertBefore(list.querySelector('[data-model-alias="beta"]'), list.firstChild);

        expect(panel._commitModelOrder()).toBe(true);
        const aliases = panel.currentData.models.map((m: any) => m.alias);
        expect(aliases).toEqual(['beta', 'copilot-model', 'alpha']);
        expect(aliases.indexOf('copilot-model')).toBe(1);
    });

    test('_commitModelOrder reports no change when DOM order matches config', () => {
        const panel = createPanel([model('alpha'), model('beta')]);
        renderPanel(panel);

        expect(panel._commitModelOrder()).toBe(false);
    });

    function setUpDrag(
        models = [model('alpha'), model('beta'), model('gamma'), model('delta')],
        providers: any[] = [],
        tallCardIndex = -1
    ) {
        const panel = createPanel(models, providers);
        renderPanel(panel);
        panel.refreshDefaultModelsSection = jest.fn();
        panel._bindModelDragSort();

        const list = panel.querySelector('#model-list');
        const cards = Array.from(list.querySelectorAll('.sp-model-card')) as any[];
        const gap = declaration(ruleBody(panelCss(), '.sp-card-grid'), 'gap');
        window.getComputedStyle = () => ({ rowGap: gap, columnGap: gap });
        list.getBoundingClientRect = () => ({ left: 0, top: 0 });
        const slotOf = (card: any) =>
            Number(card.style.order || Array.from(list.querySelectorAll('.sp-model-card')).indexOf(card));
        cards.forEach((card) => {
            card.getBoundingClientRect = () => {
                const slot = slotOf(card);
                const tallRow = tallCardIndex < 0 ? -1 : Math.floor(slotOf(cards[tallCardIndex]) / 2);
                const row = Math.floor(slot / 2);
                const left = (slot % 2) * 252;
                const top = row * 72 + (row > tallRow && tallRow >= 0 ? 140 : 0);
                return { left, top, right: left + 240, bottom: top + (row === tallRow ? 200 : 60) };
            };
            Object.defineProperties(card, {
                offsetLeft: { get: () => card.getBoundingClientRect().left },
                offsetTop: { get: () => card.getBoundingClientRect().top },
                offsetWidth: { get: () => 240 },
                offsetHeight: {
                    get: () => {
                        const { top, bottom } = card.getBoundingClientRect();
                        return bottom - top;
                    }
                }
            });
            card.animate = jest.fn(() => ({ cancel: jest.fn() }));
        });
        const drag = {
            down(card: any, clientX: number, clientY: number) {
                dispatchPointer(card, 'pointerdown', { clientX, clientY });
            },
            move(clientX: number, clientY: number) {
                dispatchPointer(list, 'pointermove', { clientX, clientY });
            },
            up(clientX: number, clientY: number) {
                dispatchPointer(window, 'pointerup', { clientX, clientY });
            },
            cancel(clientX: number, clientY: number) {
                dispatchPointer(window, 'pointercancel', { clientX, clientY });
            }
        };
        // 与旧的 dragstart 语义一致：默认已在第一张卡片上进入拖动状态
        drag.down(cards[0], 10, 10);
        drag.move(10, 30);
        expect(cards[0].classList.contains('is-dragging')).toBe(true);
        expect(list.hasAttribute('data-dragging')).toBe(true);
        return { panel, list, cards, drag };
    }

    test('dragging animates cards across rows without moving the source node or repeating at a stationary pointer', () => {
        const {
            panel,
            list,
            cards: [alpha, beta, gamma, delta],
            drag
        } = setUpDrag();
        drag.move(100, 100);
        expect(alpha.classList.contains('is-dragging')).toBe(true);
        expect(list.hasAttribute('data-dragging')).toBe(true);
        expect(cardOrder(panel)).toEqual(['alpha', 'beta', 'gamma', 'delta']);
        expect([alpha, beta, gamma, delta].map((card) => Number(card.style.order))).toEqual([2, 0, 1, 3]);
        expect(beta.animate).toHaveBeenCalledWith(
            [{ transform: 'translate(252px, 0px)' }, { transform: 'translate(0, 0)' }],
            expect.any(Object)
        );
        expect(gamma.animate).toHaveBeenCalledWith(
            [{ transform: 'translate(-252px, 72px)' }, { transform: 'translate(0, 0)' }],
            expect.any(Object)
        );
        expect(delta.animate).not.toHaveBeenCalled();
        drag.move(100, 100);
        expect(beta.animate).toHaveBeenCalledTimes(1);
        expect(gamma.animate).toHaveBeenCalledTimes(1);
        expect(panel.scheduleSave).not.toHaveBeenCalled();

        drag.up(100, 100);
        expect(panel.querySelector('#model-list')).toBe(list);
        expect(list.hasAttribute('data-dragging')).toBe(false);
        expect(cardOrder(panel)).toEqual(['beta', 'gamma', 'alpha', 'delta']);
        expect(panel.currentData.models.map((m: any) => m.alias)).toEqual(cardOrder(panel));
        expect(alpha.classList.contains('is-dragging')).toBe(false);
        expect(alpha.style.order || '').toBe('');
        expect(alpha.style.transform || '').toBe('');
        expect(alpha.querySelector('.edit-model-btn').dataset.index).toBe('2');
        expect(alpha.querySelector('.delete-model-btn').dataset.index).toBe('2');
        expect(panel.scheduleSave).not.toHaveBeenCalled();
        expect(panel._saveModelOrder).toHaveBeenCalledTimes(1);
        expect(panel.refreshDefaultModelsSection).toHaveBeenCalledTimes(1);
    });

    test('pointercancel rolls back a moved preview and does not save', () => {
        const {
            panel,
            cards: [alpha, beta],
            drag
        } = setUpDrag();
        drag.move(360, 30);
        expect(alpha.style.order).toBe('1');
        expect(beta.animate).toHaveBeenCalledTimes(1);
        drag.cancel(360, 30);

        expect(alpha.classList.contains('is-dragging')).toBe(false);
        expect(alpha.style.order || '').toBe('');
        expect(beta.animate).toHaveBeenCalledTimes(2);
        expect(panel.scheduleSave).not.toHaveBeenCalled();
        expect(panel.currentData.models.map((m: any) => m.alias)).toEqual(['alpha', 'beta', 'gamma', 'delta']);
    });

    test('dropping uses the current row after a taller card changes the grid geometry', () => {
        const {
            panel,
            cards: [alpha, , gamma, delta],
            drag
        } = setUpDrag(undefined, [], 0);
        drag.move(100, 240);
        expect(delta.getBoundingClientRect().top).toBe(72);

        drag.move(360, 76);
        drag.up(360, 76);

        expect(cardOrder(panel)).toEqual(['beta', 'gamma', 'delta', 'alpha']);
    });

    test.each([67, 100])('a small movement from y=%i does not undo a preview that grows the preceding row', (y) => {
        const {
            panel,
            cards: [alpha, , gamma],
            drag
        } = setUpDrag(undefined, [], 2);
        drag.move(100, y);
        expect(alpha.style.order).toBe('2');
        drag.move(100, y + 1);
        expect(alpha.style.order).toBe('2');
        drag.up(100, y + 3);

        expect(cardOrder(panel)).toEqual(['beta', 'gamma', 'alpha', 'delta']);
    });

    test('same-alias models cannot cross each other but do not block unrelated moves', () => {
        const first = { ...model('dup'), model_name: 'first' };
        const second = { ...model('dup'), model_name: 'second' };
        const {
            panel,
            cards: [a, gamma, b],
            drag
        } = setUpDrag([first, model('gamma'), second]);
        // 把 first 拖到 second 的槽位（第二行左列）：同 alias 不能互相越过 → 冲突告警、顺序不变
        drag.move(100, 100);
        drag.up(100, 100);
        expect(panel.currentData.models.map((item: any) => item.model_name)).toEqual(['first', 'gamma', 'second']);
        expect(panel._saveModelOrder).not.toHaveBeenCalled();
        expect(window.notificationAPI.sendNotification).toHaveBeenCalledTimes(1);

        // 把 gamma 拖到 first 的槽位：与同 alias 组无关，正常重排
        drag.down(gamma, 360, 25);
        drag.move(100, 25);
        drag.up(100, 25);
        expect(panel.currentData.models.map((item: any) => item.model_name)).toEqual(['gamma', 'first', 'second']);
        expect([a, gamma, b].map((card) => card.querySelector('.edit-model-btn').dataset.index)).toEqual([
            '1',
            '0',
            '2'
        ]);
        expect([a, gamma, b].map((card) => card.querySelector('.delete-model-btn').dataset.index)).toEqual([
            '1',
            '0',
            '2'
        ]);
        expect(panel._saveModelOrder).toHaveBeenCalledTimes(1);
    });

    test('a card is dragged by holding anywhere on it, but buttons keep their click behaviour', () => {
        const {
            panel,
            cards: [alpha],
            drag
        } = setUpDrag();
        drag.up(10, 30); // 结束 setUpDrag 进入的拖动
        expect(alpha.classList.contains('is-dragging')).toBe(false);

        // 按钮上按下不进入拖动（保留编辑/删除的点击语义）
        const editButton = alpha.querySelector('.edit-model-btn');
        drag.down(editButton, 10, 10);
        drag.move(100, 100);
        expect(alpha.classList.contains('is-dragging')).toBe(false);

        // 卡片标题上按下并移动超过阈值 → 进入拖动
        const title = alpha.querySelector('.sp-card-title');
        drag.down(title, 10, 10);
        drag.move(100, 100);
        expect(alpha.classList.contains('is-dragging')).toBe(true);
    });

    test('a short press without moving past the threshold does not start dragging', () => {
        const {
            cards: [alpha],
            drag
        } = setUpDrag();
        drag.up(10, 30);
        drag.down(alpha, 10, 10);
        drag.move(12, 12); // 位移小于启动阈值 6px
        expect(alpha.classList.contains('is-dragging')).toBe(false);
        drag.up(12, 12);
        expect(alpha.classList.contains('is-dragging')).toBe(false);
    });

    test.each(['broadcast', 'reload', 'conflict'])(
        'sorting handles a concurrent %s without whole-settings saves',
        async (source) => {
            const alpha = model('alpha');
            const beta = model('beta');
            const changed = { ...alpha, reasoning_effort: 'high' };
            const old = model('old', 'oauth');
            const added = model('added', 'oauth');
            const providers = [{ name: 'oauth', auth_provider: true }];
            const {
                panel,
                cards: [, betaCard],
                drag
            } = setUpDrag([alpha, old, beta], providers);
            Object.defineProperty(panel, 'isConnected', { value: true });
            panel.refreshProvidersSection = jest.fn();
            panel.showSaveIndicator = jest.fn();
            let broadcast!: (data: object) => void;
            let finish!: (result: object) => void;
            const save = jest.fn(
                () =>
                    new Promise((resolve) => {
                        finish = resolve;
                    })
            );
            const incoming = { providers, models: [changed, added, old, beta] };
            window.settingAPI = {
                onSettingChanged: (callback: typeof broadcast) => {
                    broadcast = callback;
                },
                loadSettingObject: async () => structuredClone(incoming),
                listModelAuthProviders: async () => [],
                updateModelSettings: save,
                saveSettingObjectDetailed: jest.fn()
            };
            panel._subscribeLocaleChanges();
            const realSave = Object.getPrototypeOf(panel)._saveModelOrder;
            let pending!: Promise<void>;
            panel._saveModelOrder = () => {
                pending = realSave.call(panel);
            };

            drag.down(betaCard, 10, 10);
            drag.move(360, 30);
            drag.up(360, 30);
            expect(cardOrder(panel)).toEqual(['beta', 'alpha']);
            await Promise.resolve();
            expect(save).toHaveBeenCalledWith({
                kind: 'order',
                expected: [
                    ['alpha', 'openai', 'alpha', 'chat'],
                    ['beta', 'openai', 'beta', 'chat']
                ],
                permutation: [1, 0]
            });
            panel._modalOverlay = document.createElement('div');
            panel._modalOverlay.innerHTML = '<input id="model-alias-input" value="draft">';
            panel._editingModelIndex = 2;
            if (source === 'reload') await panel._refreshModelAuthProviders();
            else broadcast(structuredClone(incoming));
            expect(cardOrder(panel)).toEqual(['beta', 'alpha']);
            expect(panel._editingModelIndex).toBe(3);
            expect(panel._modalOverlay.querySelector('input').value).toBe('draft');
            expect(panel.currentData.models[3]).toMatchObject({ alias: 'alpha', reasoning_effort: 'high' });

            const success = source !== 'conflict';
            finish({
                data: success ? { providers, models: [beta, added, old, changed] } : incoming,
                sideEffectFailures: []
            });
            await pending;
            expect(cardOrder(panel)).toEqual(success ? ['beta', 'alpha'] : ['alpha', 'beta']);
            expect(panel.showSaveIndicator).toHaveBeenCalledTimes(success ? 1 : 0);
            expect(window.notificationAPI.sendNotification).toHaveBeenCalledTimes(success ? 0 : 1);
            expect(window.settingAPI.saveSettingObjectDetailed).not.toHaveBeenCalled();
        }
    );

    test('two rapid drops are committed in order without briefly restoring the first drop', async () => {
        const alpha = model('alpha');
        const beta = model('beta');
        const gamma = model('gamma');
        const {
            panel,
            cards: [a, b, c],
            drag
        } = setUpDrag([alpha, beta, gamma]);
        panel.showSaveIndicator = jest.fn();
        panel.refreshProvidersSection = jest.fn();
        delete panel._saveModelOrder;
        let resolveFirst!: (result: object) => void;
        const first = new Promise((resolve) => {
            resolveFirst = resolve;
        });
        const save = jest
            .fn()
            .mockReturnValueOnce(first)
            .mockResolvedValueOnce({ data: { models: [gamma, beta, alpha] }, sideEffectFailures: [] });
        window.settingAPI = { updateModelSettings: save };
        drag.down(b, 10, 10);
        drag.move(360, 30);
        drag.up(360, 30);
        drag.down(c, 100, 100);
        drag.move(100, 30);
        drag.up(100, 30);
        const pending = panel._modelOrderSave;
        expect(cardOrder(panel)).toEqual(['gamma', 'beta', 'alpha']);
        panel._mergeModelSettings({ models: [alpha, beta, gamma] });
        expect(cardOrder(panel)).toEqual(['gamma', 'beta', 'alpha']);
        await Promise.resolve();
        expect(save).toHaveBeenCalledTimes(1);
        resolveFirst({ data: { models: [beta, alpha, gamma] }, sideEffectFailures: [] });
        await pending;

        expect(save.mock.calls.map(([change]: any[]) => change.expected.map(([alias]: string[]) => alias))).toEqual([
            ['alpha', 'beta', 'gamma'],
            ['beta', 'alpha', 'gamma']
        ]);
        expect(cardOrder(panel)).toEqual(['gamma', 'beta', 'alpha']);
        expect(panel.showSaveIndicator).toHaveBeenCalledTimes(1);
    });

    test('a drop flushes pending provider edits before requesting a reorder', async () => {
        const provider = { name: 'openai', base_url: 'https://updated.invalid' };
        const alpha = model('alpha');
        const beta = model('beta');
        const {
            panel,
            cards: [, card],
            drag
        } = setUpDrag([alpha, beta], [provider]);
        delete panel.scheduleSave;
        delete panel._saveModelOrder;
        let saved: { providers: unknown[] } = { providers: [{ name: 'openai', base_url: 'https://old.invalid' }] };
        const save = jest.fn(async (data: any) => {
            saved = structuredClone(data);
            return { data: saved, sideEffectFailures: [] };
        });
        const reorder = jest.fn(async () => ({
            data: { providers: saved.providers, models: [beta, alpha] },
            sideEffectFailures: []
        }));
        window.settingAPI = {
            loadSettingObject: async () => ({}),
            saveSettingObjectDetailed: save,
            updateModelSettings: reorder
        };
        panel.scheduleSave();
        drag.down(card, 10, 10);
        drag.move(360, 30);
        drag.up(360, 30);
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(saved).toMatchObject({ providers: [provider], models: [alpha, beta] });
        expect(save.mock.invocationCallOrder[0]).toBeLessThan(reorder.mock.invocationCallOrder[0]);
        expect(panel.currentData.providers).toEqual([provider]);
        expect(cardOrder(panel)).toEqual(['beta', 'alpha']);
    });

    test.each(['hidden', 'visible'])('a %s model update while a drop waits for ordinary save', async (visibility) => {
        const alpha = model('alpha');
        const beta = model('beta');
        const providers = [{ name: 'oauth', auth_provider: true }];
        const {
            panel,
            list,
            cards: [, betaCard],
            drag
        } = setUpDrag([alpha, beta], providers);
        const added = model('added', visibility === 'hidden' ? 'oauth' : 'openai');
        let complete!: (saved: boolean) => void;
        const pending = new Promise<boolean>((resolve) => {
            complete = resolve;
        });
        panel._saving = true;
        panel._settingsSaveCompletion = pending;
        drag.down(betaCard, 10, 10);
        drag.move(360, 30);
        drag.up(360, 30);
        panel._mergeModelSettings({ models: [alpha, added, beta] });
        expect(panel.querySelector('#model-list')).not.toBe(list);
        panel._saving = false;
        complete(true);
        await pending;
        // 等待 endDrag 里的异步续跑结束
        await new Promise((resolve) => setTimeout(resolve, 0));

        if (visibility === 'hidden') {
            expect(cardOrder(panel)).toEqual(['beta', 'alpha']);
            expect(panel.currentData.models).toEqual([beta, added, alpha]);
            expect(panel.querySelector('.edit-model-btn').dataset.index).toBe('0');
            expect(panel._saveModelOrder).toHaveBeenCalledTimes(1);
        } else {
            expect(cardOrder(panel)).toEqual(['alpha', 'added', 'beta']);
            expect(panel._saveModelOrder).not.toHaveBeenCalled();
            expect(window.notificationAPI.sendNotification).toHaveBeenCalledTimes(1);
        }
    });

    test('a delayed drop does not move the wrong card when two indistinguishable identities swap', async () => {
        const low = { ...model('alpha'), reasoning_effort: 'low' };
        const high = { ...model('alpha'), reasoning_effort: 'high' };
        const beta = model('beta');
        const {
            panel,
            cards: [, betaCard],
            drag
        } = setUpDrag([low, beta, high]);
        let complete!: (saved: boolean) => void;
        const pending = new Promise<boolean>((resolve) => {
            complete = resolve;
        });
        panel._saving = true;
        panel._settingsSaveCompletion = pending;
        drag.down(betaCard, 10, 10);
        drag.move(360, 30);
        drag.up(360, 30);
        panel._mergeModelSettings({ models: [high, beta, low] });
        panel._saving = false;
        complete(true);
        await pending;
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(panel.currentData.models).toEqual([high, beta, low]);
        expect(panel._saveModelOrder).not.toHaveBeenCalled();
        expect(window.notificationAPI.sendNotification).toHaveBeenCalledTimes(1);
    });

    test('a supplier edit submitted while sorting waits for the ordering snapshot', async () => {
        const provider = { name: 'openai', base_url: 'https://old.invalid' };
        const panel = createPanel([model('alpha'), model('beta')], [provider]);
        panel._editingProviderIndex = 0;
        panel._modalOverlay = document.createElement('div');
        panel._modalOverlay.innerHTML =
            '<input id="provider-name-input" value="openai"><input id="provider-url-input" value="https://updated.invalid">';
        panel.append(panel._modalOverlay);
        panel.closeModal = jest.fn();
        let finish!: () => void;
        panel._modelOrderSave = new Promise<void>((resolve) => {
            finish = resolve;
        });
        const edited = panel.saveProvider();
        expect(panel.currentData.providers).toEqual([provider]);
        panel._mergeModelSettings({ providers: [provider], models: [model('beta'), model('alpha')] });
        panel._modelOrderSave = null;
        finish();
        await edited;
        expect(panel.currentData.providers[0].base_url).toBe('https://updated.invalid');
        expect(panel.scheduleSave).toHaveBeenCalledTimes(1);
    });

    test('offline sequential drops restore the confirmed order, not another optimistic order', async () => {
        const models = ['alpha', 'beta', 'gamma'].map((alias) => model(alias));
        const {
            panel,
            cards: [a, b, c],
            drag
        } = setUpDrag(models);
        panel.showSaveIndicator = jest.fn();
        delete panel._saveModelOrder;
        window.settingAPI = {
            updateModelSettings: jest.fn(async () => {
                throw new Error('offline');
            }),
            loadSettingObject: jest.fn(async () => {
                throw new Error('offline');
            })
        };
        drag.down(b, 10, 10);
        drag.move(360, 30);
        drag.up(360, 30);
        drag.down(c, 100, 100);
        drag.move(100, 30);
        drag.up(100, 30);
        expect(cardOrder(panel)).toEqual(['gamma', 'beta', 'alpha']);
        await panel._modelOrderSave;

        expect(window.settingAPI.updateModelSettings).toHaveBeenCalledTimes(2);
        expect(panel.currentData.models).toEqual(models);
        expect(cardOrder(panel)).toEqual(['alpha', 'beta', 'gamma']);
        expect(panel.showSaveIndicator).not.toHaveBeenCalled();
        expect(window.notificationAPI.sendNotification).toHaveBeenCalledTimes(1);
    });

    test('confirming provider deletion uses its current index after an OAuth refresh', () => {
        const oauth = { name: 'oauth', auth_provider: 'oauth' };
        const p = { name: 'P' };
        const q = { name: 'Q' };
        const panel = createPanel([model('p', 'P'), model('q', 'Q')], [oauth, p, q]);
        panel.showModal = (html: string) => {
            panel.insertAdjacentHTML('beforeend', html);
        };
        panel.closeModal = jest.fn();
        panel.deleteProvider(1);

        panel._mergeModelSettings({ providers: structuredClone([p, q]) });
        panel.querySelector('#confirm-delete-provider-btn').click();

        expect(panel.currentData.providers.map((entry: any) => entry.name)).toEqual(['Q']);
        expect(panel.currentData.models.map((entry: any) => entry.alias)).toEqual(['q']);
        expect(panel.scheduleSave).toHaveBeenCalledTimes(1);
    });

    test('adding only a hidden model during a drag keeps the active cards and updates their indices', () => {
        const models = [model('alpha'), model('beta')];
        const providers = [{ name: 'oauth', auth_provider: 'oauth' }];
        const {
            panel,
            list,
            cards: [, beta],
            drag
        } = setUpDrag(models, providers);
        drag.down(beta, 10, 10);
        drag.move(360, 30);
        expect(beta.style.order).toBe('0');

        panel._mergeModelSettings({ providers, models: [model('hidden', 'oauth'), ...models] });
        expect(panel.querySelector('#model-list')).toBe(list);
        drag.up(360, 30);

        expect(cardOrder(panel)).toEqual(['beta', 'alpha']);
        expect(panel.currentData.models.map((entry: any) => entry.alias)).toEqual(['hidden', 'beta', 'alpha']);
        expect(panel._saveModelOrder).toHaveBeenCalledTimes(1);
    });

    test('model & provider grids break to three columns at the default settings width', () => {
        const panel = createPanel([model('alpha')]);
        renderPanel(panel);
        panel.insertAdjacentHTML('afterbegin', panel.renderProvidersSection());

        // 列宽断点写在组件的 .sp-card-grid 规则里：从 CSS 里解析 minmax(Npx,1fr)，
        // 再按 auto-fill 的排布算法算一遍，保证「内容区可用宽度够不够放 3 列」是被真实验证的。
        const SETTINGS_CONTENT_WIDTH = 756; // 默认设置窗口（1440 宽）里内容区的实测可用宽度
        const gridBody = ruleBody(panelCss(), '.sp-card-grid');
        const [rowGap, columnGap = rowGap] = (declaration(gridBody, 'gap') || '').trim().split(/\s+/);
        const gap = Number.parseFloat(declaration(gridBody, 'column-gap') || columnGap);
        expect(Number.isFinite(gap)).toBe(true);
        expect(declaration(gridBody, 'display')).toBe('grid');
        const match = (declaration(gridBody, 'grid-template-columns') || '').match(/minmax\((\d+)px,\s*1fr\)/);
        expect(match).not.toBeNull();
        const minColumnWidth = Number(match![1]);
        const columns = Math.floor((SETTINGS_CONTENT_WIDTH + gap) / (minColumnWidth + gap));

        expect(columns).toBeGreaterThanOrEqual(3);
        for (const selector of ['#model-list', '#provider-list']) {
            expect(panel.querySelector(selector).classList.contains('sp-card-grid')).toBe(true);
        }
    });

    function dispatchTouch(target: any, type: string, changed: Array<Record<string, any>> = []) {
        const event = new window.Event(type, { bubbles: true, cancelable: true });
        Object.assign(event, { touches: [], changedTouches: changed });
        target.dispatchEvent(event);
        return event;
    }

    function longPressDrag(card: any, touchId: number, clientX: number, clientY: number) {
        card.dispatchEvent(
            new window.CustomEvent('od-longpress-drag', {
                bubbles: true,
                detail: { touchId, clientX, clientY }
            })
        );
    }

    test('model cards keep native touch scrolling: touch starts dragging only after the long-press ring', () => {
        // 卡片不设 touch-action: none：手指在卡片上滑动仍然是面板滚动。
        // 拖动改由 touchLongPressScript 的长按满环（data-od-longpress-drag）触发。
        expect(
            ruleBodiesIncluding(panelCss(), '.sp-model-card').every((body) => !declaration(body, 'touch-action'))
        ).toBe(true);
        const rule = ruleBody(panelCss(), '.sp-model-card');
        expect(declaration(rule, 'user-select')).toBe('none');
        expect(declaration(rule, 'cursor')).toBe('grab');
        const dragging = ruleBody(panelCss(), '.sp-model-card.is-dragging');
        expect(declaration(dragging, 'cursor')).toBe('grabbing');

        const {
            panel,
            list,
            cards: [alpha],
            drag
        } = setUpDrag();
        drag.up(10, 30);
        // 触摸按下后位移超过阈值也不起拖（这段位移留给面板滚动）
        dispatchPointer(alpha, 'pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 });
        dispatchPointer(list, 'pointermove', { pointerType: 'touch', clientX: 120, clientY: 120 });
        expect(alpha.classList.contains('is-dragging')).toBe(false);

        // 长按满环：touchLongPressScript 在卡片上派发 od-longpress-drag 后才进入拖动
        longPressDrag(alpha, 7, 10, 10);
        expect(alpha.classList.contains('is-dragging')).toBe(true);
        expect(list.hasAttribute('data-dragging')).toBe(true);
        // 触摸拖动由 touchend 收尾
        dispatchTouch(alpha, 'touchend', [{ identifier: 7, clientX: 10, clientY: 10 }]);
        expect(alpha.classList.contains('is-dragging')).toBe(false);
        expect(panel._saveModelOrder).not.toHaveBeenCalled();
    });

    test('touch long-press drag drives the card with touch events and survives the long-press pointercancel', () => {
        const {
            panel,
            list,
            cards: [alpha],
            drag
        } = setUpDrag();
        drag.up(10, 30);

        // 浏览器在长按识别时会派发 pointercancel（触摸序列被接管），触摸拖动不能依赖它
        dispatchPointer(alpha, 'pointerdown', { pointerId: 9, pointerType: 'touch', clientX: 10, clientY: 10 });
        dispatchPointer(window, 'pointercancel', { pointerId: 9, pointerType: 'touch', clientX: 10, clientY: 10 });

        longPressDrag(alpha, 9, 10, 10);
        expect(alpha.classList.contains('is-dragging')).toBe(true);

        // 触摸移动换位（第二槽位 = beta 的位置），卡片跟随
        const move = dispatchTouch(alpha, 'touchmove', [{ identifier: 9, clientX: 360, clientY: 30 }]);
        expect(move.defaultPrevented).toBe(true);
        expect(alpha.style.order).toBe('1');
        expect(alpha.style.transform).toContain('translate');

        dispatchTouch(alpha, 'touchend', [{ identifier: 9, clientX: 360, clientY: 30 }]);
        expect(alpha.classList.contains('is-dragging')).toBe(false);
        expect(list.hasAttribute('data-dragging')).toBe(false);
        expect(panel.currentData.models.map((m: any) => m.alias)).toEqual(['beta', 'alpha', 'gamma', 'delta']);
        expect(panel._saveModelOrder).toHaveBeenCalledTimes(1);
    });

    test('touch dragging blocks panel scrolling through touchmove only while a drag is active', () => {
        const {
            list,
            cards: [alpha],
            drag
        } = setUpDrag();
        drag.up(10, 30);
        const touchMove = () => dispatchTouch(alpha, 'touchmove', [{ identifier: 1, clientX: 10, clientY: 10 }]);
        // 未拖动：不拦滚动
        expect(touchMove().defaultPrevented).toBe(false);

        longPressDrag(alpha, 1, 10, 10);
        // 拖动中：拦掉滚动，让手指位移只驱动卡片
        expect(touchMove().defaultPrevented).toBe(true);
        expect(list.hasAttribute('data-dragging')).toBe(true);
        dispatchTouch(alpha, 'touchend', [{ identifier: 1, clientX: 10, clientY: 10 }]);
        expect(touchMove().defaultPrevented).toBe(false);
    });

    test('another pointer lifting does not detach the window listeners of an active drag', () => {
        const {
            panel,
            list,
            cards: [alpha, beta],
            drag
        } = setUpDrag();
        drag.up(10, 30);
        drag.down(alpha, 10, 10);
        drag.move(10, 30);
        expect(alpha.classList.contains('is-dragging')).toBe(true);

        // 第二根手指按下另一张卡、又抬起：不抢占手势，也不能把 window 监听摘掉
        dispatchPointer(beta, 'pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 360, clientY: 10 });
        dispatchPointer(window, 'pointerup', { pointerId: 2, pointerType: 'touch', clientX: 360, clientY: 10 });

        // 第一根手指继续拖动并松手，拖动必须正常收尾（摘了监听就会卡在 is-dragging）
        drag.move(360, 30);
        drag.up(360, 30);
        expect(alpha.classList.contains('is-dragging')).toBe(false);
        expect(list.hasAttribute('data-dragging')).toBe(false);
        expect(panel.currentData.models.map((m: any) => m.alias)).toEqual(['beta', 'alpha', 'gamma', 'delta']);
    });

    test('releasing after the grid was rebuilt mid-drag cancels instead of committing stale cards', () => {
        const models = [model('alpha'), model('beta'), model('gamma'), model('delta')];
        const providers = [{ name: 'openai', provider_type: 'openai' }];
        const { panel, list, drag } = setUpDrag(models, providers);
        drag.move(360, 30);
        expect(panel.querySelector('.sp-model-card').style.order).toBe('1');

        // 拖动期间并发设置更新换了模型顺序 → 网格整体重建，旧卡片脱离文档
        const fresh = [model('beta'), model('alpha'), model('gamma'), model('delta')];
        panel._mergeModelSettings({ providers, models: fresh }, true);
        expect(panel.querySelector('#model-list')).not.toBe(list);

        drag.up(360, 30);

        // 旧卡片已失效：不提交、不保存，也不弹告警
        expect(panel.currentData.models.map((m: any) => m.alias)).toEqual(['beta', 'alpha', 'gamma', 'delta']);
        expect(panel._saveModelOrder).not.toHaveBeenCalled();
        expect(window.notificationAPI.sendNotification).not.toHaveBeenCalled();
    });

    test('card layout comes from CSS classes, not inline styles', () => {
        const panel = createPanel(
            [model('alpha')],
            [{ name: 'openai', provider_type: 'openai', base_url: 'https://api.openai.com/v1', api_key: 'sk-test' }]
        );
        renderPanel(panel);
        panel.insertAdjacentHTML('afterbegin', panel.renderProvidersSection());

        // 卡片区的结构样式统一走 .sp-card-* 类，模板里不再逐处写 style="…"
        const inlineStyled = Array.from(panel.querySelectorAll('.sp-card, .sp-card *')).filter((el: any) =>
            el.hasAttribute('style')
        );
        expect(inlineStyled).toEqual([]);

        expect(panel.querySelector('.sp-model-card .sp-card-head')).toBeTruthy();
        expect(panel.querySelector('.sp-model-card .sp-card-body')).toBeTruthy();
        expect(panel.querySelector('.sp-model-card .sp-card-title')?.textContent).toBe('alpha');
        expect(panel.querySelector('.sp-model-card .sp-card-desc')?.textContent).toContain('openai / alpha');
        expect(panel.querySelector('.sp-card[data-provider-index] .sp-card-title')).toBeTruthy();
        expect(panel.querySelector('.sp-card[data-provider-index] .sp-card-desc')).toBeTruthy();
    });

    test('card title is smaller than the panel section title', () => {
        // 名称字号由 .sp-card-title 统一控制，应比 14px 的区块标题小一号
        const titleSize = Number(
            (declaration(ruleBody(panelCss(), '.sp-card-title'), 'font-size') || '').replace('px', '')
        );
        const sectionSize = Number(
            (declaration(ruleBody(panelCss(), '.sp-section-title'), 'font-size') || '').replace('px', '')
        );
        expect(titleSize).toBeLessThan(sectionSize);
        expect(titleSize).toBe(13);
    });

    function cardPanelWithProvider() {
        const panel = createPanel(
            [model('alpha')],
            [{ name: 'openai', provider_type: 'openai', base_url: 'https://api.openai.com/v1', api_key: 'sk-test' }]
        );
        renderPanel(panel);
        panel.insertAdjacentHTML('afterbegin', panel.renderProvidersSection());
        return panel;
    }

    test('provider / model action bars float out of layout and carry the hover scrim', () => {
        const panel = cardPanelWithProvider();
        const actionBars = [
            panel.querySelector('.sp-card[data-provider-index] .sp-card-actions'),
            panel.querySelector('.sp-model-card .sp-card-actions')
        ];
        expect(actionBars.every(Boolean)).toBe(true);
        for (const bar of actionBars) {
            expect(bar.classList.contains('sp-card-actions-float')).toBe(true);
        }

        // 悬浮态：绝对定位脱离排版，不挤压标题等元素
        const floatRule = ruleBody(panelCss(), '.sp-card-actions-float');
        expect(declaration(floatRule, 'position')).toBe('absolute');
        // 半透明蒙版由主题背景色混出（前一行为不支持 color-mix 的兜底），深浅色下都能透出卡片底色
        expect(floatRule).toMatch(/background:\s*color-mix\([^;]*var\(--sp-color-bg\)[^;]*transparent\)/);

        // 只在 hover / 聚焦卡片时显示（隐藏规则在 custom.css）
        const customCss = fs.readFileSync(new URL('../../../renderer/styles/custom.css', import.meta.url), 'utf8');
        const hidden = ruleBody(customCss, '.sp-card .sp-card-actions');
        expect(declaration(hidden, 'opacity')).toBe('0');
        expect(declaration(hidden, 'pointer-events')).toBe('none');
        for (const selector of ['.sp-card:hover .sp-card-actions', '.sp-card:focus-within .sp-card-actions']) {
            const shown = ruleBody(customCss, selector);
            expect(declaration(shown, 'opacity')).toBe('1');
            expect(declaration(shown, 'pointer-events')).toBe('auto');
        }
    });

    test('commercial OAuth provider shows signed-out state as a tag beside the OAuth tag', () => {
        const panel = createPanel(
            [model('alpha')],
            [
                {
                    name: 'github-copilot',
                    provider_type: 'openai',
                    base_url: 'https://api.githubcopilot.com',
                    auth_provider: 'copilot'
                }
            ]
        );
        panel.modelAuthProviders = [
            {
                id: 'copilot',
                displayName: 'GitHub Copilot',
                commercial: true,
                status: { loggedIn: false }
            }
        ];
        panel.insertAdjacentHTML('afterbegin', panel.renderProvidersSection());

        const card = panel.querySelector('.sp-card[data-provider-index]');
        const tags = Array.from(card.querySelectorAll('.sp-provider-tags .sp-tag'), (tag: any) => tag.textContent);
        // 未登录紧跟在 OAuth 标签之后，不再单独占一行
        expect(tags).toEqual(['OpenAI Compatible (兼容协议)', 'OAuth', '未登录']);
        // OAuth 与未登录同组，宽度不够时整组换行，不会把「未登录」单独挤到下一行
        const oauthGroup = card.querySelector('.sp-provider-tag-group');
        expect(Array.from(oauthGroup.children, (tag: any) => tag.textContent)).toEqual(['OAuth', '未登录']);
        const groupRule = ruleBody(panelCss(), '.sp-provider-tag-group');
        expect(declaration(groupRule, 'display')).toBe('inline-flex');
        // 登录状态行只剩 base_url 一条 desc
        expect(card.querySelectorAll('.sp-card-desc')).toHaveLength(1);
        expect(card.querySelector('.sp-card-desc').textContent).toBe('https://api.githubcopilot.com');

        // 已登录：标签里不再出现「未登录」，改为单独一行展示账号
        panel.modelAuthProviders[0].status = {
            loggedIn: true,
            account: { displayName: 'octocat' }
        };
        panel.innerHTML = '';
        panel.insertAdjacentHTML('afterbegin', panel.renderProvidersSection());
        const loggedInCard = panel.querySelector('.sp-card[data-provider-index]');
        const loggedInTags = Array.from(
            loggedInCard.querySelectorAll('.sp-provider-tags .sp-tag'),
            (tag: any) => tag.textContent
        );
        expect(loggedInTags).toEqual(['OpenAI Compatible (兼容协议)', 'OAuth']);
        const descs = Array.from(loggedInCard.querySelectorAll('.sp-card-desc'), (el: any) => el.textContent);
        expect(descs).toEqual(['https://api.githubcopilot.com', '已登录：octocat']);
    });

    test('provider name, base_url, model alias and full path stay on one line and truncate', () => {
        for (const selector of ['.sp-card-title', '.sp-card-desc']) {
            const rule = ruleBody(panelCss(), selector);
            expect(declaration(rule, 'white-space')).toBe('nowrap');
            expect(declaration(rule, 'overflow')).toBe('hidden');
            expect(declaration(rule, 'text-overflow')).toBe('ellipsis');
        }

        // 提供方名称在「图标 + 文字」的 flex 行内要能收缩，否则省略号不会生效
        const providerTitle = ruleBody(panelCss(), '.sp-provider-title');
        expect(declaration(providerTitle, 'max-width')).toBe('100%');
        const providerTitleText = ruleBody(panelCss(), '.sp-provider-title > .sp-card-title');
        expect(declaration(providerTitleText, 'min-width')).toBe('0');

        // 截断后完整文本仍可通过 title 悬浮查看
        const panel = cardPanelWithProvider();
        const providerCard = panel.querySelector('.sp-card[data-provider-index]');
        expect(providerCard.querySelector('.sp-card-title').getAttribute('title')).toBe('openai');
        expect(providerCard.querySelector('.sp-card-desc').getAttribute('title')).toBe('https://api.openai.com/v1');
        const modelCard = panel.querySelector('.sp-model-card');
        expect(modelCard.querySelector('.sp-card-title').getAttribute('title')).toBe('alpha');
        expect(modelCard.querySelector('.sp-card-desc').getAttribute('title')).toBe('openai / alpha');
    });
});
