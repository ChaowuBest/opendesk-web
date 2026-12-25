/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import { MODAL_CSS, CLOSE_SVG, detectDarkMode } from './confirmModal.ts';
import { escapeHtml } from '../../common/utils/escape.js';
import { showWorkspacePicker } from './workspacePicker.ts';

const CODEX_MODAL_CSS = `
[data-codex-migration] .od-confirm-modal-card { width: 640px; max-width: 94vw; }
[data-codex-migration] .od-confirm-modal-body { max-height: 65vh; overflow-y: auto; }
.od-codex-hint-text { color: var(--mc-ink2); font-size: 13px; line-height: 1.6; margin: 0; }
.od-codex-source-list { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; }
.od-codex-source-btn { display: flex; align-items: center; gap: 14px; width: 100%; box-sizing: border-box; padding: 12px 14px; border: 1px solid var(--mc-line); border-radius: 10px; background: var(--mc-card-bg); color: var(--mc-ink); font: inherit; text-align: left; cursor: pointer; transition: border-color .15s, background .15s; }
.od-codex-source-btn:hover:not(:disabled) { border-color: #4267B2; background: color-mix(in srgb, #568de5 6%, var(--mc-card-bg)); }
.od-codex-source-icon { width: 36px; height: 36px; border-radius: 8px; background: rgba(66, 103, 178, .12); color: #4267B2; display: flex; align-items: center; justify-content: center; flex-shrink: 0; font-size: 16px; }
.od-modal-dark .od-codex-source-icon { color: #7AA2E8; background: rgba(122, 162, 232, .18); }
.od-codex-source-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.od-codex-source-title { font-size: 13px; font-weight: 600; color: var(--mc-ink); }
.od-codex-source-desc { font-size: 12px; color: var(--mc-ink3); line-height: 1.5; overflow-wrap: anywhere; }
.od-codex-source-arrow { color: var(--mc-ink3); font-size: 12px; flex-shrink: 0; }
.od-codex-toolbar { display: flex; gap: 10px; align-items: center; margin: 12px 0 10px; flex-wrap: wrap; }
.od-codex-input { flex: 1; min-width: 140px; box-sizing: border-box; height: 36px; background: var(--mc-card-bg); color: var(--mc-ink); border: 1px solid var(--mc-line); border-radius: 8px; padding: 6px 10px; font: inherit; font-size: 13px; }
.od-codex-tools-label { display: flex; align-items: center; gap: 8px; width: 100%; font-size: 13px; color: var(--mc-ink2); flex-wrap: wrap; }
.od-codex-tools-select { flex: 1; min-width: 200px; height: 36px; box-sizing: border-box; background: var(--mc-card-bg); color: var(--mc-ink); border: 1px solid var(--mc-line); border-radius: 8px; padding: 4px 8px; font-family: inherit; font-size: 13px; }
.od-codex-list { max-height: 300px; overflow-y: auto; border: 1px solid var(--mc-line); border-radius: 8px; }
.od-codex-row { display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; border-bottom: 1px solid var(--mc-line); cursor: pointer; }
.od-codex-row:last-child { border-bottom: 0; }
.od-codex-row input { margin-top: 4px; accent-color: var(--mc-accent); }
.od-codex-row span { min-width: 0; overflow-wrap: anywhere; color: var(--mc-ink); }
.od-codex-row small { display: block; color: var(--mc-ink3); margin-top: 4px; }
.od-codex-description, .od-codex-status { color: var(--mc-ink2); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.od-codex-status { margin-top: 12px; min-height: 20px; }
.od-codex-workspace { display: flex; align-items: center; gap: 10px; width: 100%; box-sizing: border-box; min-height: 36px; margin-top: 8px; padding: 8px 12px; border: 1px solid var(--mc-line); border-radius: 8px; background: var(--mc-card-bg); color: var(--mc-ink); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
.od-codex-workspace span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.od-codex-back-btn { margin-right: auto; }
[data-codex-migration] button:disabled { opacity: .5; cursor: default; }
`;

const SOURCES = [
    {
        id: 'scan',
        icon: 'fa-magnifying-glass',
        labelKey: 'taskTransfer.scanCodex',
        descKey: 'taskTransfer.scanCodexDesc'
    },
    { id: 'files', icon: 'fa-file-lines', labelKey: 'taskTransfer.pickCodex', descKey: 'taskTransfer.pickCodexDesc' },
    {
        id: 'memory',
        icon: 'fa-folder-tree',
        labelKey: 'taskTransfer.pickMemory',
        descKey: 'taskTransfer.pickMemoryDesc'
    }
];

let opening = false;

export function showCodexMigration(host, t) {
    if (opening || document.querySelector('[data-task-transfer], [data-codex-migration]')) return;
    opening = true;
    try {
        const dialog = new CodexMigrationDialog(host, t);
        dialog.open();
        return dialog;
    } finally {
        opening = false;
    }
}

class CodexMigrationDialog {
    constructor(host, t) {
        this.host = host;
        this.t = t;
        this.stage = 'source';
        this.entries = [];
        this.selected = new Set();
        this.busy = false;
        this.query = '';
        this.previousFocus = document.activeElement;
    }

    open() {
        this.overlay = document.createElement('div');
        this.overlay.className = 'od-confirm-modal-overlay';
        this.overlay.dataset.codexMigration = '';
        if (detectDarkMode(this.host)) this.overlay.classList.add('od-modal-dark');
        const sourceButtons = SOURCES.map(
            (source) => `<button type="button" class="od-codex-source-btn" data-codex-source="${source.id}">
                <span class="od-codex-source-icon"><i class="fas ${source.icon}" aria-hidden="true"></i></span>
                <span class="od-codex-source-text">
                    <span class="od-codex-source-title">${this.t(source.labelKey)}</span>
                    <span class="od-codex-source-desc">${this.t(source.descKey)}</span>
                </span>
                <i class="fas fa-chevron-right od-codex-source-arrow" aria-hidden="true"></i>
            </button>`
        ).join('');
        this.overlay.innerHTML = `<style>${MODAL_CSS}${CODEX_MODAL_CSS}</style>
            <div class="od-confirm-modal-card" role="dialog" aria-modal="true" aria-labelledby="od-codex-title">
                <div class="od-confirm-modal-banner info">
                    <div class="od-confirm-modal-icon"><i class="fas fa-file-import" aria-hidden="true"></i></div>
                    <div class="od-confirm-modal-banner-text">
                        <div id="od-codex-title" class="od-confirm-modal-title">${this.t('taskTransfer.migrateFromCodex')}</div>
                    </div>
                    <button type="button" class="od-confirm-modal-close" data-codex-banner-close aria-label="${this.t('common.close')}">${CLOSE_SVG}</button>
                </div>
                <div class="od-confirm-modal-body">
                    <div data-codex-source-view>
                        <p class="od-codex-hint-text">${this.t('taskTransfer.codexSourceHint')}</p>
                        <div class="od-codex-source-list">${sourceButtons}</div>
                    </div>
                    <div data-codex-selection hidden>
                        <div data-codex-destination>
                            <label class="od-codex-description" for="od-codex-workspace">${this.t('taskTransfer.workspaceLabel')}</label>
                            <button type="button" id="od-codex-workspace" class="od-codex-workspace" data-codex-workspace>
                                <i class="fa-regular fa-folder" aria-hidden="true"></i><span data-codex-workspace-path></span><i class="fa-solid fa-chevron-down" aria-hidden="true"></i>
                            </button>
                        </div>
                        <label class="od-codex-tools-label">${this.t('taskTransfer.codexTools')}
                            <select data-codex-tools class="od-codex-tools-select">
                                <option value="full">${this.t('taskTransfer.fullCodex')}</option>
                                <option value="compact">${this.t('taskTransfer.compactCodex')}</option>
                                <option value="text">${this.t('taskTransfer.textCodex')}</option>
                            </select>
                        </label>
                        <div class="od-codex-toolbar">
                            <input class="od-codex-input" data-codex-search aria-label="${this.t('taskTransfer.search')}" placeholder="${this.t('taskTransfer.search')}">
                            <button type="button" class="od-confirm-btn od-confirm-btn-cancel" data-codex-all>${this.t('taskTransfer.selectAll')}</button>
                        </div>
                        <div class="od-codex-list" data-codex-list></div>
                    </div>
                    <div class="od-codex-status" data-codex-status role="status" aria-live="polite"></div>
                </div>
                <div class="od-confirm-modal-footer">
                    <button type="button" class="od-confirm-btn od-confirm-btn-cancel od-codex-back-btn" data-codex-back hidden>${this.t('taskTransfer.changeSource')}</button>
                    <button type="button" class="od-confirm-btn od-confirm-btn-cancel" data-codex-close>${this.t('common.cancel')}</button>
                    <button type="button" class="od-confirm-btn od-confirm-btn-primary" data-codex-submit hidden disabled></button>
                </div>
            </div>`;
        document.body.appendChild(this.overlay);
        this.overlay.querySelectorAll('[data-codex-close], [data-codex-banner-close]').forEach((button) => {
            button.addEventListener('click', () => this.close());
        });
        this.overlay.querySelectorAll('[data-codex-source]').forEach((button) => {
            button.addEventListener('click', () => void this.chooseSource(button.dataset.codexSource));
        });
        this.find('[data-codex-submit]').addEventListener('click', () => void this.submit());
        this.find('[data-codex-back]').addEventListener('click', () => this.backToSources());
        this.find('[data-codex-workspace]').addEventListener('click', () => void this.chooseWorkspace());
        this.find('[data-codex-search]').addEventListener('input', (event) => {
            this.query = event.target.value.toLocaleLowerCase();
            this.renderRows();
        });
        this.find('[data-codex-all]').addEventListener('click', () => {
            const rows = this.filtered();
            const clear = rows.length > 0 && rows.every((entry) => this.selected.has(entry.id));
            for (const row of rows) {
                if (clear) this.selected.delete(row.id);
                else this.selected.add(row.id);
            }
            this.renderRows();
        });
        this.onKey = (event) => {
            if (this.choosingWorkspace) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                this.close();
                return;
            }
            if (event.key === 'Tab') {
                const controls = [
                    ...this.overlay.querySelectorAll(
                        'button:not(:disabled), input:not(:disabled), select:not(:disabled)'
                    )
                ].filter((element) => !element.hidden && !element.closest('[hidden]'));
                if (!controls.length) {
                    event.preventDefault();
                    return;
                }
                const first = controls[0],
                    last = controls[controls.length - 1];
                if (
                    event.shiftKey &&
                    (document.activeElement === first || !this.overlay.contains(document.activeElement))
                ) {
                    event.preventDefault();
                    last.focus();
                } else if (
                    !event.shiftKey &&
                    (document.activeElement === last || !this.overlay.contains(document.activeElement))
                ) {
                    event.preventDefault();
                    first.focus();
                }
            }
        };
        document.addEventListener('keydown', this.onKey, true);
        this.renderStage();
        this.find('[data-codex-source]').focus();
    }

    renderStage() {
        this.find('[data-codex-source-view]').hidden = this.stage !== 'source';
        this.find('[data-codex-selection]').hidden = this.stage !== 'selection';
        this.find('[data-codex-back]').hidden = this.stage !== 'selection';
        this.find('[data-codex-submit]').hidden = this.stage !== 'selection';
        this.find('[data-codex-destination]').hidden = this.stage !== 'selection';
        this.find('[data-codex-close]').textContent = this.t(this.stage === 'done' ? 'common.close' : 'common.cancel');
        this.updateSubmit();
    }

    async chooseSource(source) {
        if (this.busy || this.stage !== 'source') return;
        // Web 模式不注册 codexMigration 通道，明确提示而不是抛 TypeError。
        if (!window.codexMigrationAPI) {
            this.status(this.t('taskTransfer.codexUnavailable'));
            return;
        }
        this.setBusy(true);
        this.status(this.t('taskTransfer.reading'));
        try {
            const preview = await window.codexMigrationAPI.preview(source);
            if (!preview) {
                this.status('');
                return;
            }
            this.token = preview.token;
            this.entries = preview.entries;
            this.workspace = preview.workspace;
            this.selected = new Set(preview.auto ? [] : this.entries.map((entry) => entry.id));
            this.query = '';
            this.find('[data-codex-search]').value = '';
            this.stage = 'selection';
            this.renderWorkspace();
            this.renderStage();
            this.renderRows();
            this.status(this.t('taskTransfer.codexHint'));
            this.find('[data-codex-search]').focus();
        } catch (error) {
            this.status(error?.message || this.t('taskTransfer.error.invalidBundle'));
        } finally {
            this.setBusy(false);
        }
    }

    backToSources() {
        if (this.busy || this.choosingWorkspace || this.stage !== 'selection') return;
        if (this.token) void window.codexMigrationAPI.discard(this.token).catch(() => {});
        this.token = undefined;
        this.entries = [];
        this.selected.clear();
        this.query = '';
        this.stage = 'source';
        this.renderStage();
        this.renderRows();
        this.status('');
        this.find('[data-codex-source]').focus();
    }

    renderWorkspace() {
        // 显示完整绝对路径：用户要在这里确认内容迁移到了哪个目录。
        this.find('[data-codex-workspace-path]').textContent = this.workspace;
        this.find('[data-codex-workspace]').title = this.workspace;
    }

    async chooseWorkspace() {
        if (this.busy || this.choosingWorkspace || this.stage !== 'selection') return;
        this.choosingWorkspace = true;
        this.overlay.hidden = true;
        this.overlay.style.display = 'none';
        try {
            const selected = await showWorkspacePicker({
                title: this.t('taskTransfer.workspaceLabel'),
                t: this.t,
                initialWorkspace: this.workspace
            });
            if (selected) {
                this.workspace = selected;
                this.renderWorkspace();
            }
        } catch (error) {
            this.status(error.message || this.t('taskTransfer.error.invalidWorkspace'));
        } finally {
            this.choosingWorkspace = false;
            this.overlay.hidden = false;
            this.overlay.style.display = '';
            this.find('[data-codex-workspace]').focus();
        }
    }

    find(selector) {
        return this.overlay.querySelector(selector);
    }

    status(text) {
        this.find('[data-codex-status]').textContent = text;
    }

    filtered() {
        return this.entries.filter((entry) =>
            `${entry.name} ${entry.id} ${entry.project || ''}`.toLocaleLowerCase().includes(this.query)
        );
    }

    renderRows() {
        const list = this.find('[data-codex-list]');
        const rows = this.filtered();
        list.innerHTML = rows.length
            ? rows
                  .map((entry, index) => {
                      const detail = entry.id.startsWith('memory_')
                          ? this.t('taskTransfer.codexMemory')
                          : entry.kind === 'skill'
                            ? this.t('taskTransfer.codexSkill')
                            : entry.messageCount < 0
                              ? new Date(entry.modified).toLocaleString()
                              : this.t('taskTransfer.messages', { count: entry.messageCount });
                      return `<label class="od-codex-row"><input type="checkbox" data-codex-row="${index}" ${this.selected.has(entry.id) ? 'checked' : ''} ${this.busy ? 'disabled' : ''}>
                <span>${escapeHtml(entry.name || this.t('taskTransfer.unnamed'))}<small>${escapeHtml(detail)}</small>
                ${entry.project ? `<small>${escapeHtml(entry.project)}</small>` : ''}
                ${entry.archived ? `<small>${this.t('taskTransfer.archivedCodex')}</small>` : ''}
                </span></label>`;
                  })
                  .join('')
            : `<div class="od-codex-row">${this.t('taskTransfer.empty')}</div>`;
        list.querySelectorAll('[data-codex-row]').forEach((input) =>
            input.addEventListener('change', () => {
                const entry = rows[Number(input.dataset.codexRow)];
                if (input.checked) this.selected.add(entry.id);
                else this.selected.delete(entry.id);
                this.updateSubmit();
            })
        );
        this.updateSubmit();
    }

    updateSubmit() {
        const button = this.find('[data-codex-submit]');
        button.textContent = this.t('taskTransfer.codexCount', { count: this.selected.size });
        button.disabled = this.busy || this.stage !== 'selection' || !this.selected.size;
    }

    setBusy(value) {
        this.busy = value;
        this.overlay.setAttribute('aria-busy', String(value));
        this.overlay.querySelectorAll('input, button, select').forEach((element) => {
            element.disabled = value;
        });
        this.updateSubmit();
    }

    async submit() {
        if (this.busy || this.stage !== 'selection' || !this.selected.size) return;
        this.setBusy(true);
        this.status(this.t('taskTransfer.processing'));
        try {
            const value = this.find('[data-codex-tools]').value;
            const tools = value === 'compact' ? 'compact' : value === 'text' ? 'text' : 'full';
            const report = await window.codexMigrationAPI.migrate(
                this.token,
                [...this.selected],
                this.workspace,
                tools
            );
            this.token = undefined;
            // 迁移完成后调用设置接口让技能等运行时状态统一生效；设置侧内部已做容错，这里兜底记录日志。
            try {
                await window.settingAPI?.completeAgentMigration?.({
                    skills: report.skills + report.updatedSkills > 0
                });
            } catch (settingsError) {
                console.warn('Post-migration settings sync failed', settingsError);
            }
            this.status(this.t('taskTransfer.codexResult', report));
            this.stage = 'done';
            this.renderStage();
            this.find('[data-codex-close]').focus();
        } catch (error) {
            this.status(error.message || this.t('taskTransfer.error.writeFailed'));
        } finally {
            this.setBusy(false);
            this.renderRows();
        }
    }

    close() {
        if (this.busy || this.choosingWorkspace) return;
        if (this.token) void window.codexMigrationAPI.discard(this.token).catch(() => {});
        this.token = undefined;
        document.removeEventListener('keydown', this.onKey, true);
        this.overlay.remove();
        this.previousFocus?.focus();
    }
}
