import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

const localDraft = jest.fn((detail: { message?: string; attachedFilePaths?: string[] }) => {
    return detail.message === 'Prepared inspiration recipe';
});
const translate = jest.fn((key: string) => {
    const messages: Record<string, string> = {
        'renderer.inspiration.homeEntry': 'Open Inspiration',
        'renderer.inspiration.localMachine': 'Local machine',
        'renderer.inspiration.localOnlyHint': 'Inspiration assets run locally.'
    };
    return messages[key] || key;
});

jest.unstable_mockModule('../../../main/applications/inspiration/renderer/launch.js', () => ({
    isLocalInspirationDraft: localDraft
}));
jest.unstable_mockModule('../../../main/applications/inspiration/locale/renderer.js', () => ({
    createInspirationTranslator: () => translate
}));

let dom: any;
let setupInspirationHomeIntegration: typeof import('../../../main/applications/inspiration/renderer/home-integration.js').setupInspirationHomeIntegration;
let host: any;
let input: any;
let recommendation: any;
let integration: ReturnType<typeof setupInspirationHomeIntegration>;

beforeAll(async () => {
    dom = parseHTML('<!doctype html><html><body></body></html>').window;
    Object.assign(globalThis, {
        window: dom,
        document: dom.document,
        HTMLElement: dom.HTMLElement,
        CustomEvent: dom.CustomEvent,
        MutationObserver: dom.MutationObserver
    });
    ({ setupInspirationHomeIntegration } =
        await import('../../../main/applications/inspiration/renderer/home-integration.js'));
});

beforeEach(() => {
    localDraft.mockClear();
    translate.mockClear();
    dom.nodeAPI = { setDefaultExecutionNode: jest.fn() };
    dom.globalControlAPI = { openInspiration: jest.fn() };
    host = document.createElement('div');
    host.innerHTML =
        '<recommendation-panel id="home-recommendation"><div class="rec-content"><div class="rec-scroll"></div><div data-category-footer></div></div></recommendation-panel><div data-inspiration-home-hint></div>' +
        '<div id="agent-input-main"><button id="agent-input-node-btn"><span>Remote machine</span></button></div>';
    recommendation = host.querySelector('#home-recommendation');
    recommendation.setCategoryFooter = jest.fn((_category: string, footer: HTMLElement | null) => {
        recommendation.querySelector('[data-category-footer]').replaceChildren(...(footer ? [footer] : []));
    });
    input = host.querySelector('#agent-input-main');
    Object.assign(input, {
        selectedExecutionNodeId: 'remote-1',
        selectedExecutionNodeLabel: 'Remote machine',
        attachedFilePaths: ['C:/prepared/assets/sample.csv'],
        getCurrentText: () => input.currentText || '',
        _updateNodeButton: jest.fn(() => {
            input.querySelector('span').textContent = input.selectedExecutionNodeLabel;
        }),
        closeNodePanel: jest.fn(),
        currentText: 'Prepared inspiration recipe'
    });
    document.body.append(host);
    integration = setupInspirationHomeIntegration(host, {});
});

afterEach(() => {
    integration?.dispose();
    host?.remove();
});

test('forces local execution for an inspiration draft without changing the global default', () => {
    expect(input.selectedExecutionNodeId).toBe('');
    expect(input.selectedExecutionNodeLabel).toBe('Local machine');
    expect(input.querySelector('#agent-input-node-btn').disabled).toBe(true);
    expect(host.querySelector('#hp-inspiration-local-hint').hidden).toBe(false);

    const prepared = integration.prepareSubmission({
        message: 'Prepared inspiration recipe',
        attachedFilePaths: input.attachedFilePaths,
        selectedExecutionNodeId: 'remote-1'
    });
    expect(prepared).toEqual({
        submission: {
            message: 'Prepared inspiration recipe',
            attachedFilePaths: input.attachedFilePaths,
            selectedExecutionNodeId: null
        },
        taskOptions: { selectedExecutionNodeId: null, localOnly: true },
        localOnly: true
    });
    expect(dom.nodeAPI.setDefaultExecutionNode).not.toHaveBeenCalled();
});

test('restores the previous execution node when the inspiration draft is removed', () => {
    input.currentText = 'Normal task';
    integration.sync();
    expect(input.selectedExecutionNodeId).toBe('remote-1');
    expect(input.selectedExecutionNodeLabel).toBe('Remote machine');
    expect(input.querySelector('#agent-input-node-btn').disabled).toBe(false);
    expect(host.querySelector('#hp-inspiration-local-hint').hidden).toBe(true);

    const prepared = integration.prepareSubmission({ message: 'Normal task', selectedExecutionNodeId: 'remote-1' });
    expect(prepared).toEqual({
        submission: { message: 'Normal task', selectedExecutionNodeId: 'remote-1' },
        taskOptions: { selectedExecutionNodeId: 'remote-1' },
        localOnly: false
    });
    expect(dom.nodeAPI.setDefaultExecutionNode).not.toHaveBeenCalled();
});

test('reports the created task through the input event without owning task creation', () => {
    const created = jest.fn();
    input.addEventListener('home-task-created', created);
    const message = 'Read /runs/template/index.html';
    input.currentText = '';
    integration.notifyTaskCreated('task-1', input.attachedFilePaths, message);
    expect(created).toHaveBeenCalledTimes(1);
    expect(created.mock.calls[0][0].detail).toEqual({
        taskId: 'task-1',
        filePaths: input.attachedFilePaths,
        message
    });
    expect(dom.globalControlAPI.openInspiration).not.toHaveBeenCalled();
});

test('opens Inspiration from the recommendation footer and clears it on dispose', () => {
    const entry = host.querySelector('#hp-inspiration-entry');
    expect(recommendation.setCategoryFooter).toHaveBeenCalledWith('recommend', entry);
    expect(entry.closest('[data-category-footer]')).not.toBeNull();
    expect(entry.closest('.rec-scroll')).toBeNull();
    entry.dispatchEvent(new dom.Event('click', { bubbles: true }));
    expect(dom.globalControlAPI.openInspiration).toHaveBeenCalledTimes(1);
    integration.dispose();
    expect(recommendation.setCategoryFooter).toHaveBeenLastCalledWith('recommend', null);
    expect(host.querySelector('#hp-inspiration-entry')).toBeNull();
    entry.dispatchEvent(new dom.Event('click', { bubbles: true }));
    expect(dom.globalControlAPI.openInspiration).toHaveBeenCalledTimes(1);
    expect(input.selectedExecutionNodeId).toBe('remote-1');
    expect(input.selectedExecutionNodeLabel).toBe('Remote machine');
});
