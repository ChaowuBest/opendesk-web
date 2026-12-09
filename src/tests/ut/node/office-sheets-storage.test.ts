import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import * as XLSX from 'xlsx';
import { localOfficeDocumentStorage } from '../../../main/office/documentStorage.js';
import { storageFixture } from './office/storage-fixture.js';

const openEditor = storageFixture('sheets');
type Book = { sessionId: string; sheets: { id: string }[] };
function editRequest(book: Book, mode: 'save' | 'save-as') {
    return {
        sessionId: book.sessionId,
        mode,
        edits: [{ sheetId: book.sheets[0].id, row: 0, column: 0, writeValue: true, value: 246 }],
        structuralOps: [],
        chartEdits: [],
        visualEdits: [],
        visualAdditions: [],
        tableAdditions: [],
        pivotAdditions: [],
        sheetOps: [],
        sheetOrder: [],
        filterStates: [],
        hyperlinkEdits: [],
        cfStates: [],
        dvStates: [],
        pageSetupStates: [],
        noteStates: [],
        formulaValues: [],
        pivotCacheRefreshPaths: [],
        pivotRefreshUpdates: [],
        sheetProtections: [],
        definedNamesState: null
    };
}
function xlsxBytes() {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[1]]), 'Sheet1');
    return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}
async function firstCell(editor: Awaited<ReturnType<typeof openEditor>>, book: Book) {
    const result = await editor.invoke('workbook:read-range', {
        sessionId: book.sessionId,
        sheetId: book.sheets[0].id,
        range: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }
    });
    return result.cells[0].value;
}

for (const operation of ['save', 'save-as', 'csv'] as const) {
    for (const outcome of ['accept', 'cancel', 'reject', 'reject-after-write'] as const) {
        test(`Sheets ${operation} with ${outcome} from document storage`, async (t) => {
            const editor = await openEditor(t);
            const isCsv = operation === 'csv';
            const file = path.join(editor.root, isCsv ? 'source.csv' : 'source.xlsx');
            const original = isCsv ? Buffer.from('1\n') : xlsxBytes();
            await writeFile(file, original);
            const book = await editor.invoke('workbook:reopen', file);
            assert.ok(book.sessionId, JSON.stringify(book));
            const mode = operation === 'save-as' ? 'save-as' : 'save';
            const destination = operation === 'save-as' ? path.join(editor.root, 'copy.xlsx') : file;
            editor.pick(destination);
            const save = () =>
                editor.invoke('workbook:save', {
                    ...editRequest(book, mode),
                    ...(isCsv ? { csvContent: '246' } : {})
                });
            let called = false;
            editor.storage.commit = async (request, persist) => {
                called = true;
                assert.equal(request.kind, 'sheets');
                assert.equal(request.editorId, editor.sender.id);
                assert.equal(request.intent, mode);
                assert.equal(request.localPath, destination);
                if (outcome === 'cancel') throw Object.assign(new Error('picker canceled'), { code: 'canceled' });
                if (outcome === 'reject') throw new Error('provider refused');
                await persist();
                const bytes = await readFile(destination);
                if (isCsv) assert.equal(bytes.toString(), '\ufeff246');
                else assert.equal(XLSX.read(bytes).Sheets.Sheet1.A1.v, 246);
                assert.equal(await firstCell(editor, book), 1, 'session must not advance before the provider confirms');
                // Android rolls back the working copy if its document provider rejects publication.
                if (outcome === 'reject-after-write') {
                    if (mode === 'save') await writeFile(destination, original);
                    throw new Error('provider refused after writing');
                }
            };
            if (outcome.startsWith('reject')) await assert.rejects(save(), /provider refused/);
            else assert.equal((await save()).canceled, outcome === 'cancel');
            assert.ok(called);
            if (outcome !== 'accept') {
                assert.deepEqual(await readFile(file), original);
                assert.equal(
                    await firstCell(editor, book),
                    1,
                    'the original session still reads its original snapshot'
                );
                editor.storage.commit = localOfficeDocumentStorage.commit;
                assert.equal((await save()).canceled, false, 'the original session can retry');
            }
            const reopened = await editor.invoke('workbook:reopen', destination);
            assert.equal(await firstCell(editor, reopened), 246);
        });
    }
}

for (const timing of ['before-serialization', 'after-persistence'] as const) {
    test(`Sheets refuses to advance a closed session ${timing}`, async (t) => {
        const editor = await openEditor(t);
        const file = path.join(editor.root, 'shared.xlsx');
        const original = xlsxBytes();
        await writeFile(file, original);
        const book = await editor.invoke('workbook:reopen', file);
        editor.storage.commit = async (_request, persist) => {
            if (timing === 'after-persistence') await persist();
            await editor.invoke('workbook:close', book.sessionId);
            if (timing === 'before-serialization') await persist();
        };
        await assert.rejects(editor.invoke('workbook:save', editRequest(book, 'save')), /Unknown workbook session/);
        if (timing === 'before-serialization') assert.deepEqual(await readFile(file), original);
    });
}

for (const operation of ['create-xlsx', 'create-csv', 'export-csv'] as const) {
    for (const outcome of ['accept', 'reject', 'cancel'] as const) {
        test(`Sheets ${operation} with ${outcome} from document storage`, async (t) => {
            const editor = await openEditor(t);
            let destination = '';
            editor.storage.commit = async (request, persist) => {
                destination = request.localPath;
                assert.equal(request.intent, operation === 'export-csv' ? 'save-as' : 'save-new');
                assert.equal(request.editorId, editor.sender.id);
                assert.equal(request.kind, 'sheets');
                if (outcome === 'cancel') throw Object.assign(new Error('picker closed'), { code: 'canceled' });
                if (outcome === 'reject') throw new Error('provider refused');
                await persist();
                assert.deepEqual(await readFile(destination), Buffer.from(request.bytes!));
            };
            const isExport = operation === 'export-csv';
            const selected = path.join(editor.root, 'output.csv');
            const promise = isExport
                ? editor.invoke('workbook:export-csv', {
                      content: '9,8',
                      fileName: 'output.csv',
                      targetPath: selected,
                      hasFormulas: false
                  })
                : editor.invoke('workbook:create-document', {
                      type: operation === 'create-csv' ? 'csv' : 'xlsx',
                      title: `output-${editor.sender.id}`,
                      content: '9,8'
                  });
            if (isExport && outcome === 'reject') await assert.rejects(promise, /provider refused/);
            else {
                const result = await promise;
                if (outcome === 'reject') assert.match(result.error, /provider refused/);
                if (isExport) assert.equal(result.canceled, outcome === 'cancel');
                else assert.equal(result.ok, outcome === 'accept', JSON.stringify(result));
                if (outcome === 'cancel') assert.equal(result.error, undefined);
            }
            assert.ok(destination);
            assert.equal(existsSync(destination), outcome === 'accept');
            if (outcome === 'accept' && operation !== 'create-xlsx')
                assert.equal(await readFile(destination, 'utf8'), '\ufeff9,8');
        });
    }
}

for (const accepted of [true, false]) {
    test(`Sheets CSV Save As preserves the live file hash on provider ${accepted ? 'acceptance' : 'rejection'}`, async (t) => {
        const editor = await openEditor(t);
        const target = path.join(editor.root, 'source.csv');
        const baseline = '1\n';
        await writeFile(target, baseline);
        const book = await editor.invoke('workbook:reopen', target);
        editor.pick(target);
        const selection = await editor.invoke('workbook:save', editRequest(book, 'save-as'));
        assert.equal(selection.csvSaveAsPath, target);
        editor.storage.commit = async (request, persist) => {
            assert.equal(request.intent, 'save-as');
            await persist();
            assert.equal(await firstCell(editor, book), 1);
            if (!accepted) {
                await writeFile(target, baseline);
                throw new Error('provider rolled back');
            }
        };
        const exportCsv = editor.invoke('workbook:export-csv', {
            content: '345',
            targetPath: selection.csvSaveAsPath,
            fileName: 'source.csv',
            hasFormulas: false
        });
        if (accepted) assert.equal((await exportCsv).canceled, false);
        else await assert.rejects(exportCsv, /provider rolled back/);
        assert.equal(await readFile(target, 'utf8'), accepted ? '\ufeff345' : baseline);
        editor.storage.commit = localOfficeDocumentStorage.commit;
        const inPlace = await editor.invoke('workbook:save', { ...editRequest(book, 'save'), csvContent: '246' });
        assert.equal(inPlace.canceled, false);
        assert.equal(await readFile(target, 'utf8'), '\ufeff246');
    });
}

test('Sheets refuses a late overlapping save from the session replaced by an earlier publication', async (t) => {
    const editor = await openEditor(t);
    const file = path.join(editor.root, 'shared.xlsx');
    await writeFile(file, xlsxBytes());
    const book = await editor.invoke('workbook:reopen', file);
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let count = 0;
    editor.storage.commit = async (_request, persist) => {
        if (++count === 1) {
            entered.resolve();
            await resume.promise;
        }
        await persist();
    };
    const first = editRequest(book, 'save');
    first.edits[0].value = 999;
    const winner = editor.invoke('workbook:save', first);
    await entered.promise;
    const stale = assert.rejects(editor.invoke('workbook:save', editRequest(book, 'save')), /Unknown workbook session/);
    try {
        assert.equal(await firstCell(editor, book), 1);
        assert.equal(count, 1, 'the second request must wait for the first publication');
    } finally {
        resume.resolve();
    }
    assert.equal((await winner).canceled, false);
    await stale;
    assert.equal(count, 1);
    assert.equal(XLSX.read(await readFile(file)).Sheets.Sheet1.A1.v, 999);
});
