import { beforeAll, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { choose, dropdownOptions, settle } from './helpers/model-form.js';

beforeAll(async () => {
    const { window } = parseHTML('<html data-theme="light"><body></body></html>');
    Object.assign(globalThis, {
        window,
        document: window.document,
        HTMLElement: window.HTMLElement,
        Event: window.Event,
        CustomEvent: window.CustomEvent,
        customElements: window.customElements
    });
    await import('../../../renderer/components/channelSettings.js');
});

test('channel account changes save real selected values and preserve a custom timeout', async () => {
    const callMainWorld = jest.fn(async (_app: string, method: string) => {
        if (method === 'getAccountRuntimeConfig') {
            return { agentId: 'main', modeId: 'standard', dispatchPolicy: { mode: 'timeout', timeoutMinutes: 75 } };
        }
        if (method === 'getAgentModes') return [{ id: 'standard', name: 'Standard' }];
        if (method === 'getAvailableModels') return { models: ['fixture-model'] };
    });
    (window as any).applicationRegistryAPI = { callMainWorld };
    const panel = document.createElement('channel-settings-panel') as any;
    panel._agents = ['main', 'secondary'];
    panel.reload = jest.fn(async () => undefined);
    await panel.openSettingsModal('fixture-channel', 'fixture-account');
    const overlay = panel._modalOverlay as HTMLElement;
    // Linkedom omits the standard HTMLButtonElement value reflection.
    for (const button of overlay.querySelectorAll('button[role="combobox"]')) {
        Object.defineProperty(button, 'value', { get: () => button.getAttribute('value') });
    }

    const field = (name: string) => overlay.querySelector<HTMLButtonElement>(`[data-runtime-field="${name}"]`)!;
    const mode = overlay.querySelector<HTMLElement>('[data-mode-field]')!;
    const timeout = overlay.querySelector<HTMLButtonElement>('[data-dispatch-timeout]')!;
    expect(timeout.getAttribute('value')).toBe('75');
    expect(dropdownOptions(timeout).some((option) => option.getAttribute('value') === '75')).toBe(true);
    choose(field('agentId'), 'secondary');
    expect(mode.style.display).toBe('none');
    choose(field('agentId'), 'main');
    await settle();
    expect(mode.style.display).toBe('');
    choose(field('modeId'), 'standard');
    choose(field('model'), 'fixture-model');
    overlay.querySelector<HTMLButtonElement>('[data-save-runtime]')!.click();
    await settle();
    expect(callMainWorld).toHaveBeenCalledWith(
        'channelmgr',
        'setAccountRuntimeConfig',
        'fixture-channel',
        'fixture-account',
        {
            workspace: undefined,
            agentId: 'main',
            modeId: 'standard',
            model: 'fixture-model',
            dispatchPolicy: { mode: 'timeout', timeoutMinutes: 75 }
        }
    );
    overlay.remove();
});

test('channel account rows render the mode and workspace labels in English', async () => {
    const { createRendererTranslator } = await import('../../../renderer/locale.js');
    const panel = document.createElement('channel-settings-panel') as any;
    panel._t = createRendererTranslator('en-US');
    panel._channels = [{ id: 'weixin' }, { id: 'feishu' }];
    for (const { id } of panel._channels) {
        panel._accounts[id] = [{ accountId: 'one', runtime: { workspace: '/a&b', modeId: 'readonly' } }];
    }
    panel.render();
    const rows = Array.from(panel.querySelectorAll('.sp-account-runtime'), (el: Element) => el.textContent);
    expect(rows).toEqual(Array(2).fill('Workspace: /a&b · Mode: Readonly'));
});
