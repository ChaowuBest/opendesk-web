import assert from 'node:assert/strict';
import type { WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, mock, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { localOfficeDocumentStorage, type OfficeDocumentStorage } from '../../../../main/office/documentStorage.js';
import { contents, handlers, ipcMain, settings } from './electron-fixture.mjs';

const requireOfficeDependency = createRequire(
    createRequire(import.meta.url).resolve('@bitclub.ai/opendesk-office/main')
);
const hostFactories = {
    word: async () => (await import('@bitclub.ai/opendesk-office/word-main')).createOpenDeskOfficeWordHost,
    slides: async () => (await import('@bitclub.ai/opendesk-office/main')).createOpenDeskOfficeSlidesHost,
    sheets: async () => (await import('@bitclub.ai/opendesk-office/sheets-main')).createOpenDeskOfficeSheetsHost
};

type Kind = keyof typeof hostFactories;
type Factory<K extends Kind> = Awaited<ReturnType<(typeof hostFactories)[K]>>;
type Host<K extends Kind> = ReturnType<Factory<K>>;

/** Use the installed package's public factory, IPC handlers, serializers and real filesystem. */
export function storageFixture<K extends Kind>(kind: K) {
    const storage = { ...localOfficeDocumentStorage };
    let host: Host<K>;
    let directory: string;
    let nextId = 0;
    before(async () => {
        directory = await mkdtemp(path.join(tmpdir(), 'office-' + kind + '-'));
        settings.root = directory;
        await Promise.all(['userData', 'home', 'documents', 'temp'].map((dir) => mkdir(path.join(directory, dir))));
        const hook = registerHooks({
            resolve(specifier, context, nextResolve) {
                if (specifier === 'electron')
                    return { shortCircuit: true, url: new URL('./electron-fixture.mjs', import.meta.url).href };
                if (specifier === '@opendesk-office/harfbuzz-wasm?asset') {
                    const wasm = requireOfficeDependency.resolve('harfbuzzjs/dist/harfbuzz.wasm');
                    return {
                        shortCircuit: true,
                        url: 'data:text/javascript,export default ' + encodeURIComponent(JSON.stringify(wasm))
                    };
                }
                return nextResolve(specifier, context);
            }
        });
        // The packaged editor starts background autosave at module load. Keep those
        // application-lifetime intervals outside the test process's lifetime.
        const interval = globalThis.setInterval;
        const timer = mock.method(globalThis, 'setInterval', (...args: Parameters<typeof interval>) =>
            interval(...args).unref()
        );
        try {
            const createHost = await hostFactories[kind]();
            host = createHost({
                preloadPath: path.join(directory, 'preload.js'),
                rendererFilePath: path.join(directory, 'editor.html'),
                locale: 'en-US',
                documentStorage: storage,
                inlineDocumentMedia: true
            }) as Host<K>;
            host.register();
        } finally {
            timer.mock.restore();
            hook.deregister();
        }
    });
    after(async () => {
        if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    });
    return async (t: TestContext, commit: OfficeDocumentStorage['commit'] = localOfficeDocumentStorage.commit) => {
        storage.commit = commit;
        const root = await mkdtemp(path.join(directory, 'editor-'));
        const events: string[] = [];
        const sender = Object.assign(new EventEmitter(), {
            id: ++nextId,
            getURL: () => pathToFileURL(path.join(directory, 'editor.html')).href,
            isDestroyed: () => false,
            send(channel: string, ...args: unknown[]) {
                events.push(channel);
                if (channel === 'slides:host-flush-request')
                    ipcMain.emit('slides:host-flush-result', { sender }, args[0], true);
            }
        });
        const contentsStub = sender as unknown as WebContents;
        contents.set(sender.id, contentsStub);
        host.activateContents(contentsStub);
        t.after(() => {
            contents.delete(sender.id);
            sender.emit('destroyed');
        });
        return {
            root,
            sender: contentsStub,
            host,
            storage,
            events,
            pick(file: string) {
                settings.selectedPath = file;
            },
            invoke(channel: string, ...args: unknown[]) {
                const handler = handlers.get(channel);
                assert.ok(handler, channel);
                return handler({ sender }, ...args);
            }
        };
    };
}
