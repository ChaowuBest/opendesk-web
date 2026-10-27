import { beforeEach, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import {
    assertAttachmentFilePathsSupported,
    findUnsupportedAttachmentFiles
} from '../../../main/aikernel/attachment-support.js';
import type {
    InspirationLaunchRequest,
    PreparedInspirationDraft
} from '../../../main/applications/inspiration/contracts.js';

let dom: any;
let store: Map<string, string>;
let launch: typeof import('../../../main/applications/inspiration/renderer/launch.js').launchInspiration;
let isLocalDraft: typeof import('../../../main/applications/inspiration/renderer/launch.js').isLocalInspirationDraft;
let input: any;
let view: any;
let page: any;
const request: InspirationLaunchRequest = {
    requestId: 'e7c365af-d2e4-43f3-b399-780d73d4b161',
    caseId: 'landing-page',
    action: 'task',
    useSampleInputs: true
};
const draft: PreparedInspirationDraft = {
    taskId: 'task-1',
    prompt: 'Customize this template',
    filePaths: ['/runs/1/template/index.html'],
    workspace: '/runs/1',
    previewPath: '/runs/1/template/index.html',
    source: { caseId: 'landing-page', version: 1, agentRef: null }
};

function mountTask(currentText = '') {
    view = dom.document.createElement('task-view');
    view.setAttribute('task_id', 'task-1');
    view.task_status = 'waiting';
    view.getClientRects = () => (view.style.display === 'none' ? [] : [{}]);
    view.openFileInSidebar = jest.fn<any>().mockResolvedValue(undefined);
    input = dom.document.createElement('agent-input');
    input.taskId = 'task-1';
    input.value = currentText;
    input.attachedFilePaths = [];
    input.attachedImages = [];
    input.render = jest.fn();
    input.getCurrentText = () => input.value;
    input.setText = (text: string) => {
        input.value = text;
    };
    input.getUnsupportedFilePaths = jest.fn<any>().mockResolvedValue([]);
    input.attachFilePaths = jest.fn<any>().mockImplementation(async (paths: string[]) => {
        input.attachedFilePaths = [...new Set([...input.attachedFilePaths, ...paths])];
        return true;
    });
    input._saveDraftNow = jest.fn();
    input.focus = jest.fn();
    view.append(input);
    dom.document.body.append(view);
    return view;
}

async function loadRuntime() {
    jest.resetModules();
    dom = parseHTML('<!doctype html><html><body></body></html>').window;
    Object.assign(globalThis, {
        window: dom,
        document: dom.document,
        HTMLElement: dom.HTMLElement,
        Element: dom.Element,
        CustomEvent: dom.CustomEvent,
        Event: dom.Event,
        MutationObserver: dom.MutationObserver,
        localStorage: {
            getItem: (key: string) => store.get(key) ?? null,
            setItem: (key: string, value: string) => store.set(key, value),
            removeItem: (key: string) => store.delete(key)
        }
    });
    dom.settingAPI = { loadSettingObject: async () => ({ locale: 'en-US' }) };
    dom.inspirationAPI = { prepare: jest.fn<any>().mockResolvedValue(draft) };
    page = dom.document.createElement('inspiration-page');
    page.innerHTML = '<textarea>My edited prompt</textarea>';
    dom.document.body.append(page);
    dom.globalControlAPI = {
        openTask: jest.fn<any>().mockImplementation(async () => {
            page.remove();
            if (!view?.isConnected) mountTask();
        }),
        openInspiration: jest.fn<any>().mockImplementation((original: Element) => {
            view?.remove();
            dom.document.body.append(original);
        })
    };
    ({ launchInspiration: launch, isLocalInspirationDraft: isLocalDraft } =
        await import('../../../main/applications/inspiration/renderer/launch.js'));
}

async function settle() {
    for (let count = 0; count < 15; count++) await Promise.resolve();
}

function publish(status: string) {
    view.task_status = status;
    dom.document.dispatchEvent(
        new dom.CustomEvent('task-list-updated', { detail: [{ task_id: 'task-1', task_status: status }] })
    );
}

beforeEach(async () => {
    store = new Map();
    view = undefined;
    input = undefined;
    await loadRuntime();
});

test('delivers a new task draft even when local storage is unavailable', async () => {
    (globalThis.localStorage as any).setItem = () => {
        throw new Error('Storage unavailable');
    };
    await launch(request);
    expect(input.value).toBe(draft.prompt);
    expect(input.attachedFilePaths).toEqual(draft.filePaths);
});

test('retrying the same attachment request preserves the existing draft without appending twice', async () => {
    mountTask('Existing draft');
    const attach = { ...request, action: 'attach' as const, targetTaskId: 'task-1' };
    await launch(attach);
    await launch(attach);
    expect(input.value).toBe(`Existing draft\n\n${draft.prompt}`);
    expect(input.attachedFilePaths).toEqual(draft.filePaths);
});

test.each([
    ['meeting-follow-up', ['/runs/1/inputs/meeting-notes.md']],
    ['landing-page', ['/runs/1/inputs/brand-brief.md', '/runs/1/template/index.html']],
    ['mixed-inputs', ['/runs/1/inputs/data.csv', '/runs/1/inputs/notes.md']]
])('delivers %s using real attachment restrictions and plain file references', async (caseId, filePaths) => {
    mountTask('Existing draft');
    input.getUnsupportedFilePaths.mockImplementation(async (paths: string[]) =>
        findUnsupportedAttachmentFiles(paths).map((item) => item.filePath)
    );
    input.attachFilePaths.mockImplementation(async (paths: string[]) => {
        assertAttachmentFilePathsSupported(paths);
        input.attachedFilePaths = [...new Set([...input.attachedFilePaths, ...paths])];
        return true;
    });
    const prepared = { ...draft, filePaths, source: { ...draft.source, caseId } };
    dom.inspirationAPI.prepare.mockResolvedValue(prepared);
    await launch({ ...request, caseId });
    expect(input.value).toContain('Existing draft');
    expect(input.value).toContain(prepared.prompt);
    for (const filePath of filePaths) {
        if (findUnsupportedAttachmentFiles([filePath]).length) expect(input.value).toContain(filePath);
        else expect(input.attachedFilePaths).toContain(filePath);
    }
    expect(findUnsupportedAttachmentFiles(input.attachedFilePaths)).toEqual([]);
    const deliveredText = input.value;
    await launch({ ...request, caseId });
    expect(input.value).toBe(deliveredText);
    expect(input._saveDraftNow).toHaveBeenCalledTimes(1);
});

test('does not repeat plain file paths already supplied in the recipe context', async () => {
    mountTask();
    input.getUnsupportedFilePaths.mockResolvedValue(draft.filePaths);
    const prompt = `Modify this file: ${draft.filePaths[0]}`;
    dom.inspirationAPI.prepare.mockResolvedValue({ ...draft, prompt });
    await launch(request);
    expect(input.value).toBe(prompt);
    expect(input.attachFilePaths).not.toHaveBeenCalled();
});

test('restores the original detail after navigation failure and allows a clean retry', async () => {
    dom.globalControlAPI.openTask.mockImplementationOnce(async () => {
        page.remove();
        throw new Error('Cannot mount task');
    });
    await expect(launch(request)).rejects.toThrow();
    expect(page.isConnected).toBe(true);
    expect(page.querySelector('textarea').textContent).toBe('My edited prompt');
    await launch(request);
    expect(input.value).toBe(draft.prompt);
});

test('opens the current HTML after the actual running-to-stopped task transition', async () => {
    await launch(request);
    publish('waiting');
    await settle();
    expect(view.openFileInSidebar).not.toHaveBeenCalled();
    publish('running');
    publish('stopped');
    await settle();
    expect(view.openFileInSidebar).toHaveBeenCalledTimes(1);
    expect(view.openFileInSidebar).toHaveBeenCalledWith(draft.previewPath);
});

test('keeps background completion quiet and opens when the task view becomes visible', async () => {
    await launch(request);
    view.style.display = 'none';
    publish('running');
    publish('stopped');
    await settle();
    expect(view.openFileInSidebar).not.toHaveBeenCalled();
    view.style.display = '';
    // LinkeDOM does not implement capturing a non-bubbling event from descendants.
    view.dispatchEvent(new dom.CustomEvent('task-view-content-ready', { bubbles: true }));
    await settle();
    expect(view.openFileInSidebar).toHaveBeenCalledWith(draft.previewPath);
});

test('restores a pending preview after the renderer restarts', async () => {
    await launch(request);
    view.style.display = 'none';
    publish('running');
    await loadRuntime();
    mountTask();
    publish('stopped');
    await settle();
    expect(view.openFileInSidebar).toHaveBeenCalledWith(draft.previewPath);
});

test('does not open a template merely because its task failed', async () => {
    await launch(request);
    publish('running');
    publish('failed');
    await settle();
    expect(view.openFileInSidebar).not.toHaveBeenCalled();
});

test('waits until the task input is bound and its previous draft has finished restoring', async () => {
    dom.globalControlAPI.openTask.mockImplementation(async () => {
        page.remove();
        mountTask();
        input.taskId = undefined;
        input._taskLoadingLocked = true;
    });
    const pending = launch(request);
    await settle();
    expect(input.value).toBe('');
    input.value = 'Restored draft';
    input.taskId = 'task-1';
    input._taskLoadingLocked = false;
    view.dispatchEvent(new dom.CustomEvent('task-view-content-ready', { bubbles: true }));
    await pending;
    expect(input.value).toBe(`Restored draft\n\n${draft.prompt}`);
});

test('does not reopen a background result while its task has resumed running', async () => {
    await launch(request);
    view.style.display = 'none';
    publish('running');
    publish('stopped');
    publish('running');
    view.style.display = '';
    view.dispatchEvent(new dom.CustomEvent('task-view-content-ready', { bubbles: true }));
    await settle();
    expect(view.openFileInSidebar).not.toHaveBeenCalled();
    publish('stopped');
    await settle();
    expect(view.openFileInSidebar).toHaveBeenCalledTimes(1);
});

test('binds a homepage template preview only to the task created with that attachment', async () => {
    dom.inspirationAPI.prepare.mockResolvedValue({ ...draft, taskId: undefined });
    dom.globalControlAPI.openHomePage = () => {
        page.remove();
        mountTask();
        const home = dom.document.createElement('home-page');
        input.taskId = undefined;
        home.append(input);
        view.remove();
        dom.document.body.append(home);
    };
    await launch({ ...request, action: 'chat' });
    const homeInput = input;
    mountTask();
    homeInput.dispatchEvent(
        new dom.CustomEvent('home-task-created', {
            detail: { taskId: 'unrelated', filePaths: ['/other/report.csv'] },
            bubbles: true
        })
    );
    homeInput.dispatchEvent(
        new dom.CustomEvent('home-task-created', {
            detail: { taskId: 'task-1', filePaths: draft.filePaths },
            bubbles: true
        })
    );
    publish('running');
    publish('stopped');
    await settle();
    expect(view.openFileInSidebar).toHaveBeenCalledWith(draft.previewPath);
});

function mountHomeDraft() {
    mountTask('Old unsent instructions');
    input.taskId = undefined;
    input.attachedFilePaths = ['/old/report.csv'];
    input.attachedImages = [{ dataUrl: 'data:image/png;base64,old', name: 'old.png' }];
    const home = document.createElement('home-page');
    home.append(input);
    view.remove();
    document.body.append(home);
    dom.globalControlAPI.openHomePage = () => page.remove();
}

test('sending different cases to chat replaces old text, file references, attachments and images', async () => {
    mountHomeDraft();
    input.getUnsupportedFilePaths.mockImplementation(async (paths: string[]) =>
        findUnsupportedAttachmentFiles(paths).map((item) => item.filePath)
    );
    dom.inspirationAPI.prepare.mockResolvedValue({ ...draft, taskId: undefined });
    await launch({ ...request, action: 'chat' });
    expect(input.value).toBe(`${draft.prompt}\n\n${draft.previewPath}`);
    expect(input.attachedFilePaths).toEqual([]);
    expect(input.attachedImages).toEqual([]);

    const second = {
        ...draft,
        taskId: undefined,
        previewPath: undefined,
        workspace: '/runs/2',
        prompt: 'Analyze the latest weekly data',
        filePaths: ['/runs/2/inputs/data.csv']
    };
    dom.inspirationAPI.prepare.mockResolvedValue(second);
    const secondRequest = { ...request, requestId: 'second', action: 'chat' as const };
    await launch(secondRequest);
    expect(input.value).toBe(second.prompt);
    expect(input.attachedFilePaths).toEqual(second.filePaths);
    expect(input.attachedImages).toEqual([]);
    input.value += '\nMy edits';
    await launch(secondRequest);
    expect(input.value).toBe(`${second.prompt}\nMy edits`);
});

test('a failed chat replacement preserves the original unsent draft and allows retry', async () => {
    mountHomeDraft();
    const oldImages = [...input.attachedImages];
    const second = { ...draft, taskId: undefined, filePaths: ['/runs/2/inputs/data.csv'] };
    dom.inspirationAPI.prepare.mockResolvedValue(second);
    input.attachFilePaths.mockImplementationOnce(async (paths: string[]) => {
        input.attachedFilePaths.push(...paths);
        throw new Error('Attachment validation failed');
    });
    const chat = { ...request, action: 'chat' as const };
    await expect(launch(chat)).rejects.toThrow('Could not save the draft');
    expect(input.value).toBe('Old unsent instructions');
    expect(input.attachedFilePaths).toEqual(['/old/report.csv']);
    expect(input.attachedImages).toEqual(oldImages);
    await launch(chat);
    expect(input.value).toBe(second.prompt);
    expect(input.attachedFilePaths).toEqual(second.filePaths);
});

test('binds a homepage template preview when HTML is referenced in the submitted text', async () => {
    dom.inspirationAPI.prepare.mockResolvedValue({ ...draft, taskId: undefined });
    dom.globalControlAPI.openHomePage = () => {
        page.remove();
        mountTask();
        const home = document.createElement('home-page');
        input.taskId = undefined;
        input.getUnsupportedFilePaths.mockResolvedValue(draft.filePaths);
        home.append(input);
        view.remove();
        document.body.append(home);
    };
    await launch({ ...request, action: 'chat' });
    const homeInput = input;
    const message = input.value;
    expect(input.attachedFilePaths).toEqual([]);
    expect(isLocalDraft({ message, attachedFilePaths: [] })).toBe(true);
    mountTask();
    homeInput.dispatchEvent(
        new dom.CustomEvent('home-task-created', {
            detail: { taskId: 'task-1', filePaths: [], message: `${draft.previewPath}.bak` },
            bubbles: true
        })
    );
    publish('running');
    publish('stopped');
    await settle();
    expect(view.openFileInSidebar).not.toHaveBeenCalled();
    homeInput.dispatchEvent(
        new dom.CustomEvent('home-task-created', {
            detail: { taskId: 'task-1', filePaths: [], message },
            bubbles: true
        })
    );
    publish('running');
    publish('stopped');
    await settle();
    expect(view.openFileInSidebar).toHaveBeenCalledWith(draft.previewPath);
});

test('preserves receipt error codes so the detail can retry with a fresh preparation', async () => {
    dom.inspirationAPI.prepare.mockRejectedValue(
        Object.assign(new Error('invalidReceipt'), { code: 'invalidReceipt' })
    );
    await expect(launch(request)).rejects.toMatchObject({ code: 'invalidReceipt' });
});

test('recognizes a restored homepage recipe as local without changing unrelated drafts', async () => {
    const homeDraft = { ...draft, taskId: undefined, previewPath: undefined, filePaths: ['/runs/1/inputs/source.csv'] };
    dom.inspirationAPI.prepare.mockResolvedValue(homeDraft);
    const prepared = jest.fn();
    dom.document.addEventListener('inspiration-draft-prepared', prepared);
    dom.globalControlAPI.openHomePage = () => {
        page.remove();
        mountTask();
        const home = dom.document.createElement('home-page');
        input.taskId = undefined;
        home.append(input);
        view.remove();
        dom.document.body.append(home);
    };
    await launch({ ...request, action: 'chat' });
    expect(input.hasAttribute('data-inspiration-local-only')).toBe(true);
    expect(prepared).toHaveBeenCalledTimes(1);
    expect(isLocalDraft({ message: homeDraft.prompt, attachedFilePaths: homeDraft.filePaths })).toBe(true);
    expect(isLocalDraft({ message: 'An unrelated task', attachedFilePaths: [] })).toBe(false);
    await loadRuntime();
    expect(isLocalDraft({ message: homeDraft.prompt, attachedFilePaths: homeDraft.filePaths })).toBe(true);
    expect(isLocalDraft({ message: 'Work with /runs/10/example.csv', attachedFilePaths: [] })).toBe(false);
});
