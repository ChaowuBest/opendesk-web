import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import { parseHTML } from 'linkedom';
import { createRendererTranslator } from '../../../renderer/locale.ts';
import { declaration, ruleBody } from './cssRules.js';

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

    function dispatchDragEvent(target: any, type: string, extra: Record<string, any> = {}) {
        const event = new window.Event(type, { bubbles: true, cancelable: true });
        Object.assign(event, extra);
        target.dispatchEvent(event);
        return event;
    }

    test('model cards expose alias and are draggable', () => {
        const panel = createPanel([model('alpha'), model('beta')]);
        renderPanel(panel);

        const cards = Array.from(panel.querySelectorAll('.sp-model-card')) as any[];
        expect(cards).toHaveLength(2);
        expect(cards.map((card) => card.dataset.modelAlias)).toEqual(['alpha', 'beta']);
        expect(cards.every((card) => !card.hasAttribute('draggable'))).toBe(true);
        expect(
            cards.every((card) => card.querySelector('.sp-model-drag-handle')?.getAttribute('draggable') === 'true')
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
        const dataTransfer = { effectAllowed: '', dropEffect: '', setData: jest.fn(), setDragImage: jest.fn() };
        dispatchDragEvent(cards[0].querySelector('.sp-model-drag-handle'), 'dragstart', {
            clientX: 10,
            clientY: 10,
            dataTransfer
        });
        expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', models[0].alias);
        return { panel, list, cards, dataTransfer };
    }

    test('dragover animates cards across rows without moving the source node or repeating at a stationary pointer', () => {
        const {
            panel,
            list,
            cards: [alpha, beta, gamma, delta],
            dataTransfer
        } = setUpDrag();
        const pointer = { clientX: 100, clientY: 100, dataTransfer };
        dispatchDragEvent(gamma, 'dragover', pointer);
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
        dispatchDragEvent(alpha, 'dragover', pointer);
        expect(beta.animate).toHaveBeenCalledTimes(1);
        expect(gamma.animate).toHaveBeenCalledTimes(1);
        expect(panel.scheduleSave).not.toHaveBeenCalled();

        dispatchDragEvent(alpha, 'drop', pointer);
        dispatchDragEvent(alpha, 'dragend', { dataTransfer });
        expect(panel.querySelector('#model-list')).toBe(list);
        expect(list.hasAttribute('data-dragging')).toBe(false);
        expect(cardOrder(panel)).toEqual(['beta', 'gamma', 'alpha', 'delta']);
        expect(panel.currentData.models.map((m: any) => m.alias)).toEqual(cardOrder(panel));
        expect(alpha.classList.contains('is-dragging')).toBe(false);
        expect(alpha.style.order || '').toBe('');
        expect(alpha.querySelector('.edit-model-btn').dataset.index).toBe('2');
        expect(alpha.querySelector('.delete-model-btn').dataset.index).toBe('2');
        expect(panel.scheduleSave).not.toHaveBeenCalled();
        expect(panel._saveModelOrder).toHaveBeenCalledTimes(1);
        expect(panel.refreshDefaultModelsSection).toHaveBeenCalledTimes(1);
    });

    test('dragend without a drop rolls back a moved preview and does not save', () => {
        const {
            panel,
            cards: [alpha, beta],
            dataTransfer
        } = setUpDrag();
        dispatchDragEvent(beta, 'dragover', { clientX: 360, clientY: 30, dataTransfer });
        expect(alpha.style.order).toBe('1');
        expect(beta.animate).toHaveBeenCalledTimes(1);
        dispatchDragEvent(alpha, 'dragend', { dataTransfer });

        expect(alpha.classList.contains('is-dragging')).toBe(false);
        expect(alpha.style.order || '').toBe('');
        expect(beta.animate).toHaveBeenCalledTimes(2);
        expect(panel.scheduleSave).not.toHaveBeenCalled();
        expect(panel.currentData.models.map((m: any) => m.alias)).toEqual(['alpha', 'beta', 'gamma', 'delta']);
    });

    test('drop uses the current row after a taller card changes the grid geometry', () => {
        const {
            panel,
            cards: [, , gamma, delta],
            dataTransfer
        } = setUpDrag(undefined, [], 0);
        dispatchDragEvent(gamma, 'dragover', { clientX: 100, clientY: 240, dataTransfer });
        expect(delta.getBoundingClientRect().top).toBe(72);

        const pointer = { clientX: 360, clientY: 76, dataTransfer };
        dispatchDragEvent(delta, 'dragover', pointer);
        dispatchDragEvent(delta, 'drop', pointer);

        expect(cardOrder(panel)).toEqual(['beta', 'gamma', 'delta', 'alpha']);
    });

    test.each([67, 100])('a small movement from y=%i does not undo a preview that grows the preceding row', (y) => {
        const {
            panel,
            cards: [alpha, , gamma],
            dataTransfer
        } = setUpDrag(undefined, [], 2);
        dispatchDragEvent(gamma, 'dragover', { clientX: 100, clientY: y, dataTransfer });
        expect(alpha.style.order).toBe('2');
        dispatchDragEvent(gamma, 'dragover', { clientX: 100, clientY: y + 1, dataTransfer });
        expect(alpha.style.order).toBe('2');
        dispatchDragEvent(gamma, 'drop', { clientX: 100, clientY: y + 3, dataTransfer });

        expect(cardOrder(panel)).toEqual(['beta', 'gamma', 'alpha', 'delta']);
    });

    test('same-alias models cannot cross each other but do not block unrelated moves', () => {
        const first = { ...model('dup'), model_name: 'first' };
        const second = { ...model('dup'), model_name: 'second' };
        const {
            panel,
            cards: [a, gamma, b],
            dataTransfer
        } = setUpDrag([first, model('gamma'), second]);
        dispatchDragEvent(b, 'drop', { clientX: 100, clientY: 100, dataTransfer });
        expect(panel.currentData.models.map((item: any) => item.model_name)).toEqual(['first', 'gamma', 'second']);
        expect(panel._saveModelOrder).not.toHaveBeenCalled();
        expect(window.notificationAPI.sendNotification).toHaveBeenCalledTimes(1);

        dispatchDragEvent(gamma.querySelector('.sp-model-drag-handle'), 'dragstart', {
            clientX: 360,
            clientY: 25,
            dataTransfer
        });
        dispatchDragEvent(a, 'drop', { clientX: 100, clientY: 25, dataTransfer });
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
                dataTransfer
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

            dispatchDragEvent(betaCard, 'drop', { clientX: 360, clientY: 30, dataTransfer });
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
            dataTransfer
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
        dispatchDragEvent(b, 'drop', { clientX: 360, clientY: 30, dataTransfer });
        dispatchDragEvent(c.querySelector('.sp-model-drag-handle'), 'dragstart', {
            clientX: 100,
            clientY: 100,
            dataTransfer
        });
        dispatchDragEvent(a, 'drop', { clientX: 100, clientY: 30, dataTransfer });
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
            dataTransfer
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
        dispatchDragEvent(card, 'drop', { clientX: 360, clientY: 30, dataTransfer });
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
            dataTransfer
        } = setUpDrag([alpha, beta], providers);
        const added = model('added', visibility === 'hidden' ? 'oauth' : 'openai');
        let complete!: (saved: boolean) => void;
        const pending = new Promise<boolean>((resolve) => {
            complete = resolve;
        });
        panel._saving = true;
        panel._settingsSaveCompletion = pending;
        dispatchDragEvent(betaCard, 'drop', { clientX: 360, clientY: 30, dataTransfer });
        panel._mergeModelSettings({ models: [alpha, added, beta] });
        expect(panel.querySelector('#model-list')).not.toBe(list);
        panel._saving = false;
        complete(true);
        await pending;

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
            dataTransfer
        } = setUpDrag([low, beta, high]);
        let complete!: (saved: boolean) => void;
        const pending = new Promise<boolean>((resolve) => {
            complete = resolve;
        });
        panel._saving = true;
        panel._settingsSaveCompletion = pending;
        dispatchDragEvent(betaCard, 'drop', { clientX: 360, clientY: 30, dataTransfer });
        panel._mergeModelSettings({ models: [high, beta, low] });
        panel._saving = false;
        complete(true);
        await pending;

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
            dataTransfer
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
        dispatchDragEvent(b, 'drop', { clientX: 360, clientY: 30, dataTransfer });
        dispatchDragEvent(c.querySelector('.sp-model-drag-handle'), 'dragstart', {
            clientX: 100,
            clientY: 100,
            dataTransfer
        });
        dispatchDragEvent(a, 'drop', { clientX: 100, clientY: 30, dataTransfer });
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
            dataTransfer
        } = setUpDrag(models, providers);
        const pointer = { clientX: 360, clientY: 30, dataTransfer };
        dispatchDragEvent(beta, 'dragover', pointer);
        expect(beta.style.order).toBe('0');

        panel._mergeModelSettings({ providers, models: [model('hidden', 'oauth'), ...models] });
        expect(panel.querySelector('#model-list')).toBe(list);
        dispatchDragEvent(beta, 'drop', pointer);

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

    test('while dragging, the grid receives drag events instead of the animated cards', () => {
        const rule = ruleBody(panelCss(), '#model-list[data-dragging] .sp-model-card');
        expect(declaration(rule, 'pointer-events')).toBe('none');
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
});
