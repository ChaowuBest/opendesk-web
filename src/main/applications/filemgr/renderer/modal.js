/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { showConfirmModal } from '../../../../renderer/components/confirmModal.js';
import { escapeHtml } from '../../../../common/utils/escape.js';

async function runConfirmedAction(onConfirm) {
    if (typeof onConfirm !== 'function') {
        return true;
    }

    const result = await onConfirm();
    return result ?? true;
}

function modalText(t, key, vars, fallback) {
    const translated = t?.(key, vars);
    if (translated && translated !== key) {
        return translated;
    }
    return fallback.replace(/\$\{(\w+)\}/g, (_match, name) => String(vars?.[name] ?? ''));
}

export async function showDeleteRootModal({ rootName, onConfirm, mountTarget, t } = {}) {
    const escapedRootName = escapeHtml(rootName);
    const confirmed = await showConfirmModal({
        icon: 'fa-trash-can',
        iconBg: 'color-mix(in srgb, #ef4444 14%, var(--od-bg-elevated, #ffffff))',
        iconColor: '#ef4444',
        title: modalText(t, 'renderer.filemgr.source.removeDialog.title', null, 'Remove scan path'),
        message: modalText(
            t,
            'renderer.filemgr.source.removeDialog.message',
            { name: escapedRootName },
            'Remove scan path “${name}”? This folder will no longer be scanned and its search data will be cleared. No files will be deleted.'
        ),
        confirmText: modalText(t, 'renderer.filemgr.source.removeDialog.confirm', null, 'Remove'),
        cancelText: modalText(t, 'renderer.filemgr.source.removeDialog.cancel', null, 'Cancel'),
        danger: true,
        mountTarget
    });

    if (!confirmed) {
        return false;
    }

    return runConfirmedAction(onConfirm);
}

export async function showProtectedWorkspaceModal({ mountTarget, t } = {}) {
    await showConfirmModal({
        icon: 'fa-circle-info',
        iconBg: '#EFF6FF',
        iconColor: '#2563EB',
        title: escapeHtml(modalText(t, 'renderer.filemgr.protected.title', null, '当前工作空间不可删除')),
        message: escapeHtml(modalText(t, 'renderer.filemgr.protected.message', null, '当前工作空间不能在这里移除。请回到主页面切换工作空间。')).replaceAll('\n', '<br>'),
        confirmText: escapeHtml(modalText(t, 'renderer.filemgr.protected.confirm', null, '知道了')),
        cancelText: null,
        mountTarget
    });
    return false;
}

export async function showUpgradeRebuildModal({ onConfirm, mountTarget, t } = {}) {
    const confirmed = await showConfirmModal({
        title: modalText(t, 'filemgr.upgrade.rebuildDialog.title', null, 'Rebuild semantic index?'),
        message: modalText(
            t,
            'filemgr.upgrade.rebuildDialog.message',
            null,
            'OpenDesk will clear the old smart search data. Your files and folder settings will be kept. Smart search results will gradually return.'
        ),
        confirmText: modalText(t, 'filemgr.upgrade.rebuild', null, 'Rebuild semantic index'),
        cancelText: modalText(t, 'filemgr.upgrade.rebuildDialog.cancel', null, 'Cancel'),
        danger: true,
        mountTarget
    });

    return confirmed ? runConfirmedAction(onConfirm) : false;
}

export async function showResetModal({ onConfirm, mountTarget, t } = {}) {
    const confirmed = await showConfirmModal({
        icon: 'fa-trash-can',
        iconBg: '#FEF2F2',
        iconColor: '#DC2626',
        title: escapeHtml(modalText(t, 'renderer.filemgr.reset.title', null, '重置智能文件系统')),
        message: escapeHtml(modalText(t, 'renderer.filemgr.reset.message', null, '这会清除 AI 已建立的文件索引，之后会重新整理。\n不会删除你的文件，也不会取消已选择的文件夹。')).replaceAll('\n', '<br>'),
        confirmText: escapeHtml(modalText(t, 'renderer.filemgr.reset.confirm', null, '重置')),
        cancelText: escapeHtml(modalText(t, 'renderer.filemgr.reset.cancel', null, '取消')),
        danger: true,
        mountTarget
    });

    if (!confirmed) {
        return false;
    }

    return runConfirmedAction(onConfirm);
}
