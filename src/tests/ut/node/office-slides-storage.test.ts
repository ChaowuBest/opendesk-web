import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import fs, { chmod, lstat, mkdir, readFile, readdir, readlink, stat, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { localOfficeDocumentStorage } from '../../../main/office/documentStorage.js';
import { storageFixture } from './office/storage-fixture.js';

const openEditor = storageFixture('slides');

for (const intent of ['save-new', 'save', 'save-as'] as const) {
    for (const outcome of ['cancel', 'reject', 'accept'] as const) {
        test(`Slides ${intent} with ${outcome} from document storage`, async (t) => {
            const editor = await openEditor(t);
            const deck = path.join(editor.root, 'deck.pptx');
            assert.ok((await editor.invoke('slides:new-blank', 960)).slides.length);
            if (intent !== 'save-new') {
                editor.pick(deck);
                assert.equal((await editor.invoke('slides:save-as', 'deck.pptx')).ok, true);
            }
            await editor.invoke('slides:add-slide', { sourceIndex: 0, fitWidthPx: 960 });
            editor.pick(path.join(editor.root, 'copy.pptx'));
            const baseline = intent === 'save' ? await readFile(deck) : undefined;
            const save = () =>
                intent === 'save-as' ? editor.invoke('slides:save-as', 'copy.pptx') : editor.invoke('slides:save');
            let destination = '';
            editor.storage.commit = async (request, persist) => {
                assert.equal(request.kind, 'slides');
                assert.equal(request.editorId, editor.sender.id);
                assert.equal(request.intent, intent);
                destination = request.localPath;
                if (outcome === 'cancel') throw Object.assign(new Error('picker closed'), { code: 'canceled' });
                if (outcome === 'reject') throw new Error('provider rejected');
                await persist();
                assert.equal((await readFile(destination)).subarray(0, 2).toString(), 'PK');
                assert.equal(
                    await editor.invoke('slides:is-dirty'),
                    true,
                    'the provider has not acknowledged the save'
                );
            };
            const result = await save();
            assert.ok(destination, JSON.stringify(result));
            assert.equal(result.ok, outcome === 'accept', JSON.stringify(result));
            assert.equal(await editor.invoke('slides:is-dirty'), !result.ok);
            if (!result.ok) {
                if (outcome === 'cancel') assert.equal(result.error, undefined);
                else assert.match(result.error, /provider rejected/);
                if (baseline) assert.deepEqual(await readFile(deck), baseline);
                else assert.equal(existsSync(destination), false);
                editor.storage.commit = localOfficeDocumentStorage.commit;
                assert.ok((await save()).ok, 'session can retry the same save');
            }
            const reopened = await editor.invoke('slides:open-path', destination, 960);
            assert.equal(reopened.slides.length, 2);
        });
    }
}

for (const scenario of [
    'private',
    'new',
    'read-only',
    'parent-link',
    'dangling-chain',
    'cycle',
    'missing-parent'
] as const) {
    test(`Slides Save As honors filesystem target semantics for ${scenario}`, async (t) => {
        if (process.platform === 'win32') return t.skip('POSIX permissions and links');
        if (scenario === 'read-only' && process.getuid?.() === 0) return t.skip('root bypasses write permission');
        const editor = await openEditor(t);
        const dir = path.join(editor.root, 'actual');
        await mkdir(dir);
        const target = path.join(dir, 'working.pptx');
        let selected = target;
        const link = path.join(dir, 'linked.pptx');
        if (scenario === 'private' || scenario === 'read-only' || scenario === 'parent-link') {
            await writeFile(target, 'original');
            await chmod(target, scenario === 'read-only' ? 0o400 : 0o600);
        }
        if (scenario === 'parent-link') {
            const parent = path.join(editor.root, 'alias');
            await symlink(dir, parent);
            await symlink('working.pptx', link);
            selected = path.join(parent, 'linked.pptx');
        } else if (scenario === 'dangling-chain' || scenario === 'cycle' || scenario === 'missing-parent') {
            await symlink(scenario === 'missing-parent' ? './missing/working.pptx' : 'second.pptx', link);
            if (scenario !== 'missing-parent')
                await symlink(scenario === 'cycle' ? 'linked.pptx' : 'working.pptx', path.join(dir, 'second.pptx'));
            selected = link;
        }
        await editor.invoke('slides:new-blank', 960);
        editor.pick(selected);
        const result = await editor.invoke('slides:save-as', 'deck.pptx');
        const expected = !['read-only', 'cycle', 'missing-parent'].includes(scenario);
        assert.equal(result.ok, expected, JSON.stringify(result));
        if (expected) {
            assert.equal((await readFile(target)).subarray(0, 2).toString(), 'PK');
            const mode = (await stat(target)).mode & 0o777;
            assert.equal(mode, scenario === 'new' || scenario === 'dangling-chain' ? 0o666 & ~process.umask() : 0o600);
        } else if (scenario === 'read-only') {
            assert.equal(await readFile(target, 'utf8'), 'original');
            assert.equal((await stat(target)).mode & 0o777, 0o400);
        } else {
            assert.equal(existsSync(target), false);
        }
        if (selected !== target) assert.equal((await lstat(link)).isSymbolicLink(), true);
        if (scenario === 'parent-link') {
            assert.equal(await readlink(link), 'working.pptx');
            assert.equal((await lstat(path.join(editor.root, 'alias'))).isSymbolicLink(), true);
        }
        if (scenario === 'cycle' || scenario === 'dangling-chain')
            assert.equal((await lstat(path.join(dir, 'second.pptx'))).isSymbolicLink(), true);
        assert.ok((await readdir(dir)).every((name) => !name.endsWith('.tmp')));
    });
}

test('Slides preserves original bytes and removes staged output after a failure during publication', async (t) => {
    const editor = await openEditor(t);
    const target = path.join(editor.root, 'original.pptx');
    await writeFile(target, 'original presentation');
    await editor.invoke('slides:new-blank', 960);
    editor.pick(target);
    const realOpen = fs.open;
    const fault = t.mock.method(fs, 'open', async (...args: Parameters<typeof realOpen>) => {
        if (typeof args[0] === 'string' && path.basename(args[0]).startsWith('original.pptx.') && args[1] === 'r+') {
            throw Object.assign(new Error('failed to flush the staged presentation'), { code: 'EIO' });
        }
        return realOpen(...args);
    });
    syncBuiltinESMExports();
    try {
        const result = await editor.invoke('slides:save-as', 'deck.pptx');
        assert.equal(result.ok, false, JSON.stringify(result));
        assert.match(result.error, /failed to flush/);
        assert.equal(await readFile(target, 'utf8'), 'original presentation');
        assert.deepEqual(await readdir(editor.root), ['original.pptx']);
    } finally {
        fault.mock.restore();
        syncBuiltinESMExports();
    }
});

for (const outcome of ['accept', 'reject', 'session-replaced'] as const) {
    test(`Slides automation commits against the live revision on ${outcome}`, async (t) => {
        const editor = await openEditor(t);
        await editor.invoke('slides:new-blank', 960);
        editor.pick(path.join(editor.root, 'initial.pptx'));
        assert.equal((await editor.invoke('slides:save-as', 'initial.pptx')).ok, true);
        const outputPath = path.join(editor.root, 'result.pptx');
        const before = await readFile(path.join(editor.root, 'initial.pptx'));
        let called = false;
        editor.events.length = 0;
        editor.storage.commit = async (request, persist) => {
            called = true;
            assert.equal(request.intent, 'save-as');
            assert.equal(request.localPath, outputPath);
            assert.ok(!editor.events.includes('opendesk-office:presentation-program-committed'));
            if (outcome === 'reject') throw new Error('external publication failed');
            if (outcome === 'session-replaced') await editor.invoke('slides:new-blank', 960);
            await persist();
        };
        const program = editor.host.runPresentationProgram(editor.sender, {
            program: 'deck.addSlide()',
            startFrom: 'blank',
            outputPath
        });
        if (outcome === 'reject') await assert.rejects(program, /external publication failed/);
        else {
            const result = await program;
            assert.equal(result.ok, outcome === 'accept', JSON.stringify(result));
            if (!result.ok) assert.equal(result.error.code, 'REVISION_CONFLICT');
        }
        assert.ok(called);
        assert.deepEqual(await readFile(path.join(editor.root, 'initial.pptx')), before);
        assert.equal(existsSync(outputPath), outcome === 'accept');
        assert.equal(editor.events.includes('opendesk-office:presentation-program-committed'), outcome === 'accept');
        assert.deepEqual(
            (await readdir(editor.root)).filter((name) => name.endsWith('.opendesk-tmp')),
            []
        );
    });
}

for (const outcome of ['accept', 'reject', 'cancel'] as const) {
    test(`Slides automation saves dirty edits before running a program when storage returns ${outcome}`, async (t) => {
        const editor = await openEditor(t);
        const source = path.join(editor.root, 'source.pptx');
        const outputPath = path.join(editor.root, 'program.pptx');
        await editor.invoke('slides:new-blank', 960);
        editor.pick(source);
        assert.ok((await editor.invoke('slides:save-as', 'source.pptx')).ok);
        const before = await readFile(source);
        await editor.invoke('slides:add-slide', { sourceIndex: 0, fitWidthPx: 960 });
        const intents: string[] = [];
        editor.storage.commit = async (request, persist) => {
            intents.push(request.intent);
            if (request.intent === 'save') {
                assert.equal(request.localPath, source);
                assert.equal(await editor.invoke('slides:is-dirty'), true);
                if (outcome === 'cancel') throw Object.assign(new Error('picker closed'), { code: 'canceled' });
                if (outcome === 'reject') throw new Error('provider refused');
            }
            await persist();
        };
        const result = await editor.host.runPresentationProgram(editor.sender, {
            program: 'deck.addSlide()',
            startFrom: 'blank',
            outputPath,
            unsavedChanges: 'save'
        });
        assert.equal(result.ok, outcome === 'accept', JSON.stringify(result));
        assert.deepEqual(intents, result.ok ? ['save', 'save-as'] : ['save']);
        assert.equal(existsSync(outputPath), result.ok);
        if (!result.ok) {
            assert.equal(result.error.code, 'UNSAVED_CHANGES_RESOLUTION_FAILED');
            assert.equal(await editor.invoke('slides:is-dirty'), true);
            assert.deepEqual(await readFile(source), before);
        }
    });
}
