import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import {
    getAttachmentFileSupport,
    assertAttachmentFilePathsSupported,
    isAttachmentFilePathSupported
} from '../../../main/aikernel/attachment-support.js';
import { InspirationService } from '../../../main/applications/inspiration/prepare.js';
import { translateInspiration } from '../../../main/applications/inspiration/locale/index.js';

let appendDraft: typeof import('../../../main/applications/inspiration/renderer/launch.js').appendInspirationDraft;
let replaceDraft: typeof import('../../../main/applications/inspiration/renderer/launch.js').replaceInspirationDraft;
let dom: any;
let input: any;
let directory: string;
const storage = new Map<string, string>();
const catalogDirectory = fileURLToPath(new URL('./fixtures/', import.meta.url));

beforeAll(async () => {
    dom = parseHTML('<html><body></body></html>').window;
    Object.assign(globalThis, {
        window: dom,
        document: dom.document,
        HTMLElement: dom.HTMLElement,
        Node: dom.Node,
        Event: dom.Event,
        CustomEvent: dom.CustomEvent,
        customElements: dom.customElements,
        MutationObserver: dom.MutationObserver,
        localStorage: {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => storage.set(key, value),
            removeItem: (key: string) => storage.delete(key)
        }
    });
    jest.unstable_mockModule('../../../renderer/components/confirmModal.ts', () => ({ showConfirmModal: jest.fn() }));
    jest.unstable_mockModule('../../../renderer/components/imageLightbox.js', () => ({ showImageLightbox: jest.fn() }));
    jest.unstable_mockModule('../../../platforms/bridges/renderer.ts', () => ({ NativeBridgeProxy: class {} }));
    jest.unstable_mockModule('../../../renderer/components/slash-command.ts', () => ({
        getSlashCommands: () => [],
        filterSlashCommands: () => [],
        executeSlashCommand: jest.fn(),
        refreshPluginSlashCommands: jest.fn()
    }));
    await import('../../../renderer/components/agentinput.js');
    ({ appendInspirationDraft: appendDraft, replaceInspirationDraft: replaceDraft } =
        await import('../../../main/applications/inspiration/renderer/launch.js'));
});

beforeEach(async () => {
    storage.clear();
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-draft-delivery-'));
    dom.taskManagerAPI = { getAttachmentFileSupport: async () => getAttachmentFileSupport() };
    input = document.createElement('agent-input');
    // Replace only visual rendering and background discovery. Attachment validation,
    // text editing and draft persistence use the actual input component methods.
    input.connectedCallback = () => {};
    input.disconnectedCallback = () => {};
    input.autoResizeTextarea = () => {};
    input.render = () => {
        const value = input.getCurrentText();
        input.innerHTML = '<textarea id="agent-input-textarea"></textarea>';
        const textarea = input.querySelector('textarea');
        textarea.value = value;
        textarea.setSelectionRange = () => {};
    };
    input.render();
    document.body.append(input);
    input.taskId = 'delivery-task';
    input.setText('Existing instructions');
});

afterEach(async () => {
    clearTimeout(input?._draftSaveTimer);
    input?.remove();
    await fs.rm(directory, { recursive: true, force: true });
});

test.each(['weekly-insight', 'meeting-follow-up', 'landing-page'])(
    'prepares and persists the actual %s case using the real input attachment policy',
    async (caseId) => {
        const createTask = jest.fn(async () => 'delivery-task');
        const service = new InspirationService({
            catalogDirectory,
            runsDirectory: directory,
            locale: () => 'zh-CN',
            translate: (_key, params) => Object.values(params).join('\n'),
            validateSkills: async () => {},
            validateTarget: async () => {},
            createTask
        });
        const prepared = await service.prepare({
            caseId,
            requestId: randomUUID(),
            action: 'task',
            useSampleInputs: true
        });
        await appendDraft(input, prepared);
        expect(createTask).toHaveBeenCalledTimes(1);
        expect(input.getCurrentText()).toContain('Existing instructions');
        expect(input.getCurrentText()).toContain(prepared.prompt);
        assertAttachmentFilePathsSupported(input.attachedFilePaths);
        const persisted = JSON.parse(storage.get('opendesk:task-draft:delivery-task')!);
        expect(persisted.text).toBe(input.getCurrentText());
        expect(persisted.filePaths).toEqual(input.attachedFilePaths);
        for (const filePath of prepared.filePaths) {
            expect((await fs.stat(filePath)).isFile()).toBe(true);
            expect(persisted.filePaths.includes(filePath) || persisted.text.includes(filePath)).toBe(true);
        }
        // 附件走真实输入组件策略：受支持扩展名的样例输入进附件列表，其余留作文本引用。
        expect(input.attachedFilePaths).toEqual(
            prepared.filePaths.filter((filePath) => isAttachmentFilePathSupported(filePath))
        );
    }
);

test('replacing successive case drafts clears old attachments and images using the real input component', async () => {
    const service = new InspirationService({
        catalogDirectory,
        runsDirectory: directory,
        locale: () => 'en-US',
        translate: (key, params) => translateInspiration('en-US', key, params),
        validateSkills: async () => {},
        validateTarget: async () => {},
        createTask: async () => 'unused'
    });
    for (const caseId of ['weekly-insight', 'meeting-follow-up', 'landing-page', 'weekly-insight']) {
        input.addImage('data:image/png;base64,old', 'old.png');
        const prepared = await service.prepare({
            caseId,
            requestId: randomUUID(),
            action: 'chat',
            useSampleInputs: true
        });
        await replaceDraft(input, prepared);
        expect(input.getCurrentText()).toBe(prepared.prompt);
        expect(input.attachedImages).toEqual([]);
        expect(input.attachedFilePaths).toEqual(
            prepared.filePaths.filter((filePath) => isAttachmentFilePathSupported(filePath))
        );
        const persisted = JSON.parse(storage.get('opendesk:task-draft:delivery-task')!);
        expect(persisted.text).toBe(prepared.prompt);
        expect(persisted.images).toEqual([]);
        expect(persisted.filePaths).toEqual(input.attachedFilePaths);
    }
});
