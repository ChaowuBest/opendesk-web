import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import fs, { readFile, readdir, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import AdmZip from 'adm-zip';
import { storageFixture } from './office/storage-fixture.js';

const openEditor = storageFixture('word');

function documentBytes(text: string): Buffer {
    const zip = new AdmZip();
    zip.addFile(
        '[Content_Types].xml',
        Buffer.from(
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
        )
    );
    zip.addFile(
        '_rels/.rels',
        Buffer.from(
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
        )
    );
    zip.addFile(
        'word/document.xml',
        Buffer.from(
            `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`
        )
    );
    return zip.toBuffer();
}

for (const intent of ['save', 'save-as', 'save-new'] as const) {
    for (const outcome of ['accept', 'cancel', 'reject', 'reject-after-write'] as const) {
        test(`Word ${intent} with ${outcome} from document storage`, async (t) => {
            const editor = await openEditor(t);
            const source = path.join(editor.root, 'source.docx');
            const original = documentBytes('original');
            const edited = documentBytes('edited');
            await writeFile(source, original);
            const opened = await editor.invoke('docs:open-path', source);
            assert.ok(opened.dataUrl);
            editor.pick(path.join(editor.root, 'copy.docx'));
            let destination = '';
            editor.storage.commit = async (request, persist) => {
                assert.equal(request.editorId, editor.sender.id);
                assert.equal(request.kind, 'word');
                assert.equal(request.intent, intent);
                assert.deepEqual(Buffer.from(request.bytes!), edited);
                destination = request.localPath;
                if (outcome === 'cancel') throw Object.assign(new Error('picker closed'), { code: 'canceled' });
                if (outcome === 'reject') throw new Error('provider refused');
                await persist();
                assert.deepEqual(await readFile(destination), edited);
                if (intent !== 'save') {
                    const probe = await editor.invoke('docs:save-to', destination, edited, false);
                    assert.match(
                        probe.error,
                        /not authorized/,
                        'the pending save must not grant access to the destination'
                    );
                }
                if (outcome === 'reject-after-write') throw new Error('provider refused');
            };
            const result = await editor.invoke('docs:' + intent, intent === 'save' ? source : 'copy.docx', edited);
            assert.ok(destination, 'the registered handler called the host storage');
            assert.equal(result.ok, outcome === 'accept', JSON.stringify(result));
            if (outcome.startsWith('reject')) assert.match(result.error, /provider refused/);
            if (intent !== 'save') {
                const probe = await editor.invoke('docs:save-to', destination, edited, false);
                assert.match(probe.error, outcome === 'accept' ? /already exists/ : /not authorized/);
            }
            if (outcome === 'cancel') assert.equal(result.error, undefined);
            if (outcome === 'reject' || outcome === 'cancel') {
                if (intent === 'save') assert.deepEqual(await readFile(source), original);
                else assert.equal(existsSync(destination), false);
            } else {
                assert.deepEqual(await readFile(destination), edited);
                if (outcome === 'accept') {
                    const reopened = await editor.invoke('docs:open-path', destination);
                    assert.equal(reopened.dataUrl.split(',')[1], edited.toString('base64'));
                }
            }
            assert.deepEqual(
                (await readdir(path.dirname(destination))).filter((name) => name.endsWith('.tmp')),
                []
            );
        });
    }
}

test('Word preserves external edits to an open document before consulting storage', async (t) => {
    const editor = await openEditor(t, async () => assert.fail('external file must not be written'));
    const target = path.join(editor.root, 'shared.docx');
    await writeFile(target, documentBytes('opened'));
    await editor.invoke('docs:open-path', target);
    const externallyEdited = documentBytes('modified by a different process');
    await writeFile(target, externallyEdited);
    assert.equal((await editor.invoke('docs:save', target, documentBytes('conflicting edit'))).ok, false);
    assert.deepEqual(await readFile(target), externallyEdited);
});

test('Word refuses to overwrite a document after an unexpected filesystem rename error', async (t) => {
    const editor = await openEditor(t);
    const target = path.join(editor.root, 'original.docx');
    const original = documentBytes('original');
    await writeFile(target, original);
    await editor.invoke('docs:open-path', target);
    const realRename = fs.rename;
    let injected = false;
    const fault = t.mock.method(fs, 'rename', async (...args: Parameters<typeof realRename>) => {
        if (typeof args[1] === 'string' && path.basename(args[1]) === 'original.docx') {
            injected = true;
            throw Object.assign(new Error('simulated media error'), { code: 'EIO' });
        }
        return realRename(...args);
    });
    syncBuiltinESMExports();
    try {
        const result = await editor.invoke('docs:save', target, documentBytes('new edit'));
        assert.ok(injected, 'rename fault reached the packaged writer');
        assert.equal(result.ok, false, JSON.stringify(result));
        assert.match(result.error, /simulated media error/);
        assert.deepEqual(await readFile(target), original);
        assert.deepEqual(await readdir(editor.root), ['original.docx']);
    } finally {
        fault.mock.restore();
        syncBuiltinESMExports();
    }
});
