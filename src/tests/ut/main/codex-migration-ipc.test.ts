import { beforeAll, beforeEach, afterEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OpenDialogReturnValue } from 'electron';
import type { TaskImportEntry } from '../../../main/utils/task-bundle.js';

const handlers = new Map<string, (...args: any[]) => Promise<any>>();
const chooseOpen = jest.fn<() => Promise<OpenDialogReturnValue>>();
const showMessageBox = jest.fn();
const warn = jest.fn();
const currentWorkspace = jest.fn(() => os.tmpdir());

jest.unstable_mockModule('electron', () => ({
    app: { once: jest.fn() },
    dialog: { showOpenDialog: chooseOpen, showMessageBox },
    ipcMain: { handle: (name: string, handler: any) => handlers.set(name, handler) }
}));
jest.unstable_mockModule('../../../main/utils/setting.js', () => ({
    Setting: { getInstance: () => ({ getEffectiveWorkspace: currentWorkspace }) },
    getOpendeskDirectory: () => os.tmpdir(),
    resolveOpendeskDirectoryReadOnly: () => os.tmpdir()
}));
jest.unstable_mockModule('../../../locale/index.js', () => ({
    t: (key: string) => key,
    translateWithDomain: (key: string) => key
}));
jest.unstable_mockModule('../../../main/utils/logger.js', () => ({ logger: { warn } }));

function makeEntry(id: string): TaskImportEntry {
    return {
        id,
        name: id,
        parentId: null,
        messageCount: 2,
        sourcePath: '/src/' + id + '.jsonl',
        readJson: async () => ({ task_id: id })
    };
}

const report = {
    created: 1,
    appended: 0,
    enriched: 0,
    skipped: 0,
    conflicts: 0,
    memories: 0,
    updated: 0,
    skills: 0,
    updatedSkills: 0
};

describe('codex migration service and IPC', () => {
    let register: any;
    let workspace: string;
    const sender = {};
    const runner = {
        discover: jest.fn(),
        preview: jest.fn(),
        migrate: jest.fn()
    };
    const invoke = (name: string, ...args: any[]) => handlers.get(`codexMigration:${name}`)!({ sender }, ...args);

    beforeAll(async () => {
        ({ registerCodexMigrationHandlers: register } = await import('../../../main/utils/migration/codex/ipc.js'));
    });

    beforeEach(async () => {
        handlers.clear();
        chooseOpen.mockReset();
        showMessageBox.mockReset();
        warn.mockClear();
        runner.discover.mockReset();
        runner.preview.mockReset();
        runner.migrate.mockReset();
        const { app } = await import('electron');
        (app.once as unknown as jest.Mock).mockClear();
        workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'od-codex-ipc-'));
        currentWorkspace.mockReturnValue(workspace);
        runner.discover.mockResolvedValue({
            entries: [makeEntry('codex_a')],
            restoreArtifacts: async () => ({ restored: 0, failed: 0 }),
            dispose: async () => {}
        });
        runner.preview.mockResolvedValue({
            entries: [makeEntry('codex_a'), makeEntry('codex_b')],
            restoreArtifacts: async () => ({ restored: 0, failed: 0 }),
            dispose: async () => {}
        });
        runner.migrate.mockResolvedValue(report);
        register(() => ({ webContents: sender }), runner);
    });

    afterEach(async () => {
        const { app } = await import('electron');
        for (const [event, cb] of (app.once as unknown as jest.Mock).mock.calls) {
            if (event === 'will-quit') (cb as () => void)();
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
        fs.rmSync(workspace, { recursive: true, force: true });
    });

    test('scans local Codex without any native dialog or system message box and strips readJson closures', async () => {
        const result = await invoke('previewCodexImport', 'scan');
        expect(result.status).toBe('ok');
        expect(result.data.auto).toBe(true);
        expect(result.data.workspace).toBe(workspace);
        expect(result.data.entries).toEqual([expect.objectContaining({ id: 'codex_a', name: 'codex_a' })]);
        expect('readJson' in result.data.entries[0]).toBe(false);
        expect(chooseOpen).not.toHaveBeenCalled();
        expect(showMessageBox).not.toHaveBeenCalled();
        expect(runner.preview).not.toHaveBeenCalled();
        await invoke('discardCodexImport', result.data.token);
    });

    test('only opens native file/folder pickers for explicit file or memory choices and preserves cancel', async () => {
        const dir = workspace;
        chooseOpen.mockResolvedValueOnce({ canceled: true, filePaths: [] });
        expect(await invoke('previewCodexImport', 'files')).toEqual({ status: 'ok', data: null });
        expect(chooseOpen.mock.calls[0][1].properties).toEqual(['openFile', 'multiSelections']);
        expect(runner.preview).not.toHaveBeenCalled();

        chooseOpen.mockResolvedValueOnce({ canceled: false, filePaths: [dir] });
        expect((await invoke('previewCodexImport', 'memory')).status).toBe('ok');
        expect(chooseOpen.mock.calls[1][1].properties).toEqual(['openDirectory']);
        expect(runner.preview).toHaveBeenCalledWith([dir]);

        chooseOpen.mockResolvedValueOnce({ canceled: false, filePaths: ['/a.jsonl', '/b.jsonl'] });
        const picked = await invoke('previewCodexImport', 'files');
        expect(picked.data.auto).toBe(false);
        expect(runner.preview).toHaveBeenLastCalledWith(['/a.jsonl', '/b.jsonl']);
        expect(showMessageBox).not.toHaveBeenCalled();
        await invoke('discardCodexImport', picked.data.token);
    });

    test('rejects invalid source payloads without opening dialogs', async () => {
        for (const bad of ['unknown', '', undefined, null, 1, {}]) {
            expect(await invoke('previewCodexImport', bad)).toEqual({
                status: 'error',
                message: 'taskTransfer.error.invalidTask'
            });
        }
        expect(chooseOpen).not.toHaveBeenCalled();
        expect(showMessageBox).not.toHaveBeenCalled();
        expect(runner.discover).not.toHaveBeenCalled();
    });

    test('validates workspace, ids and tools, retains snapshot on failure and consumes token on success', async () => {
        const preview = await invoke('previewCodexImport', 'scan');
        const token = preview.data.token;
        for (const tools of ['invalid', true, false, undefined]) {
            expect(await invoke('migrateCodexImport', token, ['codex_a'], workspace, tools)).toMatchObject({
                status: 'error',
                message: 'taskTransfer.error.invalidTask'
            });
        }
        expect(await invoke('migrateCodexImport', token, [], workspace, 'full')).toMatchObject({ status: 'error' });
        expect(await invoke('migrateCodexImport', token, ['missing'], workspace, 'full')).toMatchObject({
            status: 'error'
        });
        expect(await invoke('migrateCodexImport', token, ['codex_a'], '../relative', 'full')).toEqual({
            status: 'error',
            message: 'taskTransfer.error.invalidWorkspace'
        });

        runner.migrate.mockRejectedValueOnce(new Error('temporary failure'));
        expect(await invoke('migrateCodexImport', token, ['codex_a'], workspace, 'compact')).toEqual({
            status: 'error',
            message: 'taskTransfer.error.importWriteFailed'
        });
        const retried = await invoke('migrateCodexImport', token, ['codex_a'], workspace, 'compact');
        expect(retried).toEqual({ status: 'ok', data: report });
        expect(runner.migrate).toHaveBeenLastCalledWith(expect.any(Array), workspace, 'compact');
        expect((await invoke('migrateCodexImport', token, ['codex_a'], workspace, 'compact')).message).toBe(
            'taskTransfer.error.expired'
        );
    });

    test('serializes concurrent operations and rejects non-main-window senders on all channels', async () => {
        let release!: () => void;
        runner.discover.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    release = () =>
                        resolve({
                            entries: [makeEntry('codex_a')],
                            restoreArtifacts: async () => ({ restored: 0, failed: 0 }),
                            dispose: async () => {}
                        });
                })
        );
        const pending = invoke('previewCodexImport', 'scan');
        expect(await invoke('previewCodexImport', 'scan')).toEqual({
            status: 'error',
            message: 'taskTransfer.error.expired'
        });
        release();
        const first = await pending;
        await invoke('discardCodexImport', first.data.token);

        for (const [name, ...args] of [
            ['previewCodexImport', 'scan'],
            ['discardCodexImport', 'any'],
            ['migrateCodexImport', 'any', ['codex_a'], workspace, 'full']
        ]) {
            expect(await handlers.get(`codexMigration:${name}`)!({ sender: {} }, ...args)).toEqual({
                status: 'error',
                message: 'taskTransfer.error.expired'
            });
        }
        expect(showMessageBox).not.toHaveBeenCalled();
        expect(chooseOpen).not.toHaveBeenCalled();
    });
});
