import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseHTML } from 'linkedom';
import {
    showDeleteRootModal,
    showProtectedWorkspaceModal,
    showResetModal,
    showUpgradeRebuildModal
} from '../../../../../main/applications/filemgr/renderer/modal.js';
import { createBanner } from '../../../../../main/applications/filemgr/renderer/banner.js';
import { setSnapshot } from '../../../../../main/applications/filemgr/renderer/state.js';
import { createRendererTranslator } from '../../../../../renderer/locale.ts';

test('remove scan path modal follows theme tokens and uses plain localized wording', async (t) => {
    const { document, window } = parseHTML('<!doctype html><html><head></head><body></body></html>');
    const originalDocument = globalThis.document;
    globalThis.document = document;
    t.after(() => {
        globalThis.document = originalDocument;
    });

    const resultPromise = showDeleteRootModal({
        rootName: '<classifier-test>',
        mountTarget: document.body,
        t: createRendererTranslator('zh-CN')
    });

    const overlay = document.querySelector('.od-confirm-modal-overlay');
    const styles = overlay?.querySelector('style')?.textContent ?? '';
    assert.ok(overlay);
    assert.match(styles, /background:\s*var\(--mc-card-bg/);
    assert.match(styles, /color:\s*var\(--mc-ink/);
    assert.match(styles, /border-top:\s*1px solid var\(--mc-line-soft/);
    assert.equal(document.querySelector('.od-confirm-modal-title')?.textContent, '移除扫描路径');
    assert.equal(
        document.querySelector('.od-confirm-modal-body')?.textContent,
        '要移除扫描路径「<classifier-test>」吗？移除后将不再扫描这个文件夹，相关的搜索数据会被清除，但不会删除任何文件。'
    );
    assert.equal(document.querySelector('[data-action="confirm"]')?.textContent, '移除');
    assert.equal(document.querySelector('[data-action="cancel"]')?.textContent, '取消');
    assert.equal(document.querySelector('.od-confirm-modal-body')?.querySelector('classifier-test'), null);

    document
        .querySelector('[data-action="cancel"]')
        ?.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true }));
    assert.equal(await resultPromise, false);
});

test('protected and reset dialogs display localized text literally and preserve the response', async (t) => {
    const { document, window } = parseHTML('<html><head></head><body></body></html>');
    const previous = globalThis.document;
    globalThis.document = document;
    t.after(() => { globalThis.document = previous; });
    const translate = (key) => key.endsWith('.message') ? '<note> & text\nSecond line' : '<label>';
    let resets = 0;
    for (const [open, action, expected] of [
        [showProtectedWorkspaceModal, 'confirm', false],
        [showResetModal, 'cancel', false],
        [showResetModal, 'confirm', true]
    ]) {
        const result = open({ mountTarget: document.body, t: translate, onConfirm: () => { resets++; return true; } });
        const dialog = [...document.querySelectorAll('.od-confirm-modal-overlay')].at(-1);
        const body = dialog.querySelector('.od-confirm-modal-body');
        assert.equal(body.textContent, '<note> & textSecond line');
        assert.equal(body.querySelectorAll('br').length, 1);
        assert.equal(body.querySelector('note'), null);
        assert.equal(dialog.querySelector('.od-confirm-modal-title').textContent, '<label>');
        const button = dialog.querySelector(`[data-action="${action}"]`);
        assert.equal(button.textContent, '<label>');
        button.dispatchEvent(new window.Event('click', { bubbles: true }));
        assert.equal(await result, expected);
    }
    assert.equal(resets, 1);
});

test('failed upgrade offers retry and a separately confirmed semantic rebuild', async (t) => {
    const { document, window } = parseHTML('<!doctype html><html><head></head><body></body></html>');
    const originalDocument = globalThis.document;
    globalThis.document = document;
    const translate = createRendererTranslator('zh-CN');
    const actions = [];
    let confirmation;
    setSnapshot({ status: 'running', upgrade: { kind: 'retry', requestId: 'failed-attempt' } });
    const banner = createBanner({
        document,
        t: translate,
        onUpgrade: (action, id) => {
            if (action === 'retry') return actions.push([action, id]);
            confirmation = showUpgradeRebuildModal({
                t: translate,
                mountTarget: document.body,
                onConfirm: () => actions.push([action, id])
            });
            return confirmation;
        }
    });
    t.after(() => {
        banner.destroy();
        setSnapshot(null);
        globalThis.document = originalDocument;
    });
    document.body.appendChild(banner.element);
    const retry = banner.element.querySelector('.fs-refresh-btn');
    const rebuild = banner.element.querySelector('.fs-rebuild-btn');
    assert.equal(retry.textContent.trim(), '重试升级');
    assert.equal(rebuild.textContent, '重建语义索引');
    assert.equal(rebuild.hidden, false);
    assert.equal(banner.element.style.getPropertyValue('--filemgr-status-rgb'), '255, 59, 48');

    const click = (button) => button.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true }));
    click(rebuild);
    assert.equal(document.querySelector('.od-confirm-modal-title').textContent, '重建语义索引？');
    assert.equal(
        document.querySelector('.od-confirm-modal-body').textContent,
        'OpenDesk 会清除旧的智能搜索数据。你的文件和文件夹设置会保留，智能搜索结果会逐步恢复。'
    );
    click(document.querySelector('[data-action="cancel"]'));
    await confirmation;
    assert.deepEqual(actions, []);

    click(retry);
    await new Promise((resolve) => setImmediate(resolve));
    click(rebuild);
    click(document.querySelector('[data-action="confirm"]'));
    await confirmation;
    assert.deepEqual(actions, [
        ['retry', 'failed-attempt'],
        ['rebuild', 'failed-attempt']
    ]);

    setSnapshot({ upgrade: { kind: 'copying', percent: 20 } });
    assert.equal(rebuild.hidden, true);
    assert.equal(retry.disabled, true);
    setSnapshot({ status: 'running', upgrade: { kind: 'space', requestId: 'low-space' } });
    assert.equal(rebuild.hidden, false);
    assert.equal(banner.element.style.getPropertyValue('--filemgr-status-rgb'), '255, 59, 48');
    setSnapshot({ status: 'running' });
    assert.equal(banner.element.style.getPropertyValue('--filemgr-status-rgb'), '52, 199, 89');
});
