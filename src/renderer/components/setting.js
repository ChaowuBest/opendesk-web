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

import { escapeHtml } from '../../common/utils/escape.js';
import { notifySettingSaveFailed, notifySettingSideEffectFailures } from '../utils/setting-side-effect-notice.ts';

class SettingEditor extends HTMLElement {
    constructor() {
        super();
    }

    connectedCallback() {
        (async () => {
            this.render();
            await this.loadSettingSchema();
            await this.loadSettingData();
            this.setUpEventListeners();
        })();
    }

    async loadSettingSchema() {
        const schema = await window.settingAPI.loadSettingSchema();
        console.log(schema);
        this.querySelector('#setting-schema-editor').setSchema(schema);
    }

    async loadSettingData() {
        const data = await window.settingAPI.loadSettingObject('stored');
        console.info('load setting data', data);
        this.querySelector('#setting-schema-editor').setValue(data);
    }

    /**
     * 错误提示统一走这里：异常消息可能来自主进程（含配置字段名、导入内容片段），
     * 直接拼进 innerHTML 会被当成标记解析。
     */
    _showErrorMessage(message) {
        this.querySelector('#setting-error-msg').innerHTML =
            `<span class="text-red-500">${escapeHtml(String(message))}</span>`;
    }

    saveSettingData() {
        const data = this.querySelector('#setting-schema-editor').getValue();
        window.settingAPI
            .saveSettingObjectDetailed(data)
            .then(({ sideEffectFailures }) => {
                window.notificationAPI.sendNotification('info', '设置', '保存成功', '设置已成功保存');
                notifySettingSideEffectFailures(sideEffectFailures);
                // 重新载入只是刷新编辑器内容：失败不能算成「保存失败」
                this.loadSettingData().catch((err) => console.warn('Failed to reload setting editor:', err));
            })
            .catch((error) => {
                notifySettingSaveFailed(error);
            });
    }

    async exportSettingData() {
        const data = this.querySelector('#setting-schema-editor').getValue();

        try {
            if (typeof window.showSaveFilePicker === 'function') {
                const opts = {
                    suggestedName: 'setting.json',
                    types: [
                        {
                            description: 'JSON 文件',
                            accept: { 'application/json': ['.json'] }
                        }
                    ]
                };
                const handle = await window.showSaveFilePicker(opts);
                const writable = await handle.createWritable();
                await writable.write(JSON.stringify(data, null, 2));
                await writable.close();
            } else if (window.fsAPI && typeof window.fsAPI.saveFile === 'function') {
                const result = await window.fsAPI.saveFile({
                    defaultPath: 'setting.json',
                    filters: [{ name: 'JSON 文件', extensions: ['json'] }]
                });
                if (result && result.filePath) {
                    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = 'setting.json';
                    a.click();
                    URL.revokeObjectURL(url);
                }
            } else {
                const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'setting.json';
                a.click();
                URL.revokeObjectURL(url);
            }
            this.querySelector('#setting-error-msg').innerHTML = '<span class="text-green-500">导出成功</span>';
        } catch (err) {
            if (err.name !== 'AbortError') {
                this._showErrorMessage(err.message);
            }
        }
    }

    async importSettingData() {
        try {
            let text;
            if (typeof window.showOpenFilePicker === 'function') {
                const [fileHandle] = await window.showOpenFilePicker({
                    types: [
                        {
                            description: 'JSON 文件',
                            accept: { 'application/json': ['.json'] }
                        }
                    ],
                    multiple: false
                });
                if (!fileHandle) return;
                const file = await fileHandle.getFile();
                text = await file.text();
            } else {
                text = await new Promise((resolve, reject) => {
                    const input = document.createElement('input');
                    input.type = 'file';
                    input.accept = '.json,application/json';
                    input.onchange = async () => {
                        if (input.files && input.files.length > 0) {
                            resolve(await input.files[0].text());
                        } else {
                            reject(new Error('未选择文件'));
                        }
                    };
                    input.click();
                });
            }

            let jsonData;
            try {
                jsonData = JSON.parse(text);
            } catch (err) {
                this._showErrorMessage(`文件内容不是有效的JSON：${err.message}`);
                return;
            }

            window.settingAPI
                .saveSettingObjectDetailed(jsonData)
                .then(({ sideEffectFailures }) => {
                    this.querySelector('#setting-error-msg').innerHTML =
                        '<span class="text-green-500">导入并保存成功</span>';
                    notifySettingSideEffectFailures(sideEffectFailures);
                    // 重新载入只是刷新编辑器内容：失败不能算成「导入失败」
                    this.loadSettingData().catch((err) => console.warn('Failed to reload setting editor:', err));
                })
                .catch((error) => {
                    notifySettingSaveFailed(error);
                    this._showErrorMessage(error.message);
                });
        } catch (err) {
            if (err.name !== 'AbortError') {
                this._showErrorMessage(err.message);
            }
        }
    }

    setUpEventListeners() {
        this.querySelector('#back-to-setting-panel-btn').addEventListener('click', () => {
            window.globalControlAPI.openSettingEditor();
        });
    }

    render() {
        this.innerHTML = `
        <div class="flex flex-col h-full w-full p-5 bg-gradient-to-br from-slate-50 via-white to-blue-50/30">
            <!-- 固定在右上角的工具栏 -->
            <div id="setting-editor-toolbar" class="sp-fixed-toolbar"></div>

            <!-- 标题 -->
            <div class="mb-4 flex items-center">
                <div class="flex items-center gap-3">
                    <button id="back-to-setting-panel-btn" class="sp-modal-close w-8 h-8 rounded-lg text-gray-400" title="返回设置">
                        <i class="fas fa-arrow-left"></i>
                    </button>
                    <h2 class="od-setting-title text-2xl font-bold bg-gradient-to-r from-gray-800 to-gray-600 bg-clip-text text-transparent">高级设置</h2>
                </div>
            </div>
            <!-- 主体内容部分 -->
            <div class="flex-1 h-full flex flex-col overflow-y-auto">
                <schema-editor
                    id="setting-schema-editor"
                    class="w-full flex-1"
                ></schema-editor>
            </div>
            <!-- 错误信息 -->
            <div id="setting-error-msg" class="min-h-[1.5em] text-sm"></div>
        </div>
        `;

        this._createSettingEditorToolbar();
    }

    _createSettingEditorToolbar() {
        const container = this.querySelector('#setting-editor-toolbar');
        if (!container) return;

        const buttons = [
            {
                id: 'save-setting-btn',
                icon: 'fa-save',
                label: '保存设置',
                primary: true,
                action: () => this.saveSettingData()
            },
            {
                id: 'export-setting-btn',
                icon: 'fa-file-export',
                label: '导出设置',
                primary: false,
                action: () => this.exportSettingData()
            },
            {
                id: 'import-setting-btn',
                icon: 'fa-file-import',
                label: '导入设置',
                primary: false,
                action: () => this.importSettingData()
            }
        ];

        const wrapper = document.createElement('div');
        wrapper.className = 'flex items-center gap-2';

        for (const btn of buttons) {
            const el = document.createElement('button');
            el.id = btn.id;
            el.className = btn.primary ? 'sp-toolbar-btn sp-toolbar-primary' : 'sp-toolbar-btn';
            el.innerHTML = `<i class="fa-solid ${btn.icon}"></i><span>${btn.label}</span>`;
            el.addEventListener('click', btn.action);
            wrapper.appendChild(el);
        }

        container.appendChild(wrapper);
    }
}

customElements.define('setting-editor', SettingEditor);
