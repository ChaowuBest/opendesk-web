import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { createRendererTranslator } from '../../../renderer/locale.js';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('codex migration modal dialog', () => {
    let showCodexMigration: any;
    let translate: any;
    const pickWorkspace = jest.fn<() => Promise<string | null>>();

    beforeAll(async () => {
        jest.unstable_mockModule('../../../renderer/components/workspacePicker.ts', () => ({
            showWorkspacePicker: pickWorkspace
        }));
        const { window } = parseHTML('<html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            CustomEvent: window.CustomEvent,
            Event: window.Event,
            customElements: window.customElements,
            requestAnimationFrame: (callback: FrameRequestCallback) => {
                callback(0);
                return 0;
            },
            cancelAnimationFrame: () => undefined
        });
        Object.defineProperty(globalThis, 'navigator', {
            value: { languages: ['zh-CN'], language: 'zh-CN' },
            configurable: true
        });
        ({ showCodexMigration } = await import('../../../renderer/components/codexMigrationDialog.js'));
        await import('../../../renderer/components/settingpanel.js');
        translate = createRendererTranslator({ locale: 'zh-CN', resolved_locale: 'zh-CN' });
    });

    beforeEach(() => {
        document.body.innerHTML = '';
        pickWorkspace.mockReset();
        (window as any).taskManagerAPI = {
            previewTaskImport: jest.fn(async () => {
                throw new Error('bundle preview must not be called by Codex migration');
            })
        };
        (window as any).codexMigrationAPI = {
            preview: jest.fn(async () => ({
                token: 'codex',
                workspace: '/current',
                auto: true,
                entries: [{ id: 'codex_one', name: 'history', project: '/example', messageCount: -1, modified: 1 }]
            })),
            discard: jest.fn(async () => {}),
            migrate: jest.fn(async () => ({
                created: 1,
                appended: 0,
                enriched: 0,
                skipped: 0,
                conflicts: 0,
                memories: 0,
                updated: 0,
                skills: 1,
                updatedSkills: 0
            }))
        };
        (window as any).settingAPI = {
            completeAgentMigration: jest.fn(async () => ({ status: 'ok' }))
        };
    });

    const open = () => showCodexMigration(document.body, translate);
    const pressEscape = () => {
        const event = new Event('keydown');
        Object.assign(event, { key: 'Escape' });
        document.dispatchEvent(event);
    };

    test('opens a settings-style modal immediately with in-page source choices and no native prompt or preview', () => {
        const dialog = open();
        const overlay = document.querySelector('[data-codex-migration]')!;
        expect(overlay).not.toBeNull();
        expect(overlay.classList.contains('od-confirm-modal-overlay')).toBe(true);
        expect(overlay.querySelector('.od-confirm-modal-card')).not.toBeNull();
        expect(overlay.querySelector('.od-confirm-modal-banner.info .od-confirm-modal-icon')).not.toBeNull();
        expect(overlay.querySelector('.od-confirm-modal-banner .od-confirm-modal-close')).not.toBeNull();
        expect(overlay.querySelector('.od-confirm-modal-footer')).not.toBeNull();
        expect(document.querySelector('#od-codex-title')!.textContent).toBe('从Codex迁移');
        expect((window as any).codexMigrationAPI.preview).not.toHaveBeenCalled();
        expect((window as any).taskManagerAPI.previewTaskImport).not.toHaveBeenCalled();
        expect(document.querySelectorAll('[data-codex-source]')).toHaveLength(3);
        expect(document.querySelector('[data-codex-source="scan"]')!.textContent).toContain('扫描本机 Codex');
        expect(document.querySelector('[data-codex-source="files"]')!.textContent).toContain('选择会话或记忆文件');
        expect(document.querySelector('[data-codex-source="memory"]')!.textContent).toContain('选择记忆目录');
        expect(pressEscape()).toBeUndefined();
        expect(document.querySelector('[data-codex-migration]')).toBeNull();
        expect((window as any).codexMigrationAPI.discard).not.toHaveBeenCalled();
    });

    test('shows a clear hint instead of throwing when the migration bridge is unavailable', async () => {
        delete (window as any).codexMigrationAPI;
        const dialog = open();
        (document.querySelector('[data-codex-source="scan"]') as HTMLButtonElement).click();
        await flush();
        expect(dialog.stage).toBe('source');
        expect(dialog.busy).toBe(false);
        expect(document.querySelector('[data-codex-status]')!.textContent).toBe('Codex 迁移仅支持桌面端应用。');
        dialog.close();
    });

    test('scans Codex inside the modal, blocks closing while reading, and saves settings state after migrate', async () => {
        let finishPreview!: (value: unknown) => void;
        (window as any).codexMigrationAPI.preview.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finishPreview = resolve;
                })
        );
        const order: string[] = [];
        const migrateMock = jest.fn(async () => {
            order.push('migrate');
            return {
                created: 1,
                appended: 0,
                enriched: 0,
                skipped: 0,
                conflicts: 0,
                memories: 0,
                updated: 0,
                skills: 1,
                updatedSkills: 0
            };
        });
        (window as any).codexMigrationAPI.migrate = migrateMock;
        (window as any).settingAPI.completeAgentMigration.mockImplementation(async () => {
            order.push('settings');
            return { status: 'ok' };
        });

        const dialog = open();
        (document.querySelector('[data-codex-source="scan"]') as HTMLButtonElement).click();
        expect(dialog.busy).toBe(true);
        pressEscape();
        expect(document.querySelector('[data-codex-migration]')).not.toBeNull();
        expect(document.querySelector<HTMLButtonElement>('[data-codex-source="files"]')!.disabled).toBe(true);

        finishPreview({
            token: 'codex',
            workspace: '/current',
            auto: true,
            entries: [{ id: 'codex_one', name: 'history', project: '/example', messageCount: -1, modified: 1 }]
        });
        await flush();
        expect((window as any).codexMigrationAPI.preview).toHaveBeenCalledWith('scan');
        expect(dialog.stage).toBe('selection');
        expect(dialog.selected.size).toBe(0);
        expect(document.body.textContent).toContain('/example');
        expect(document.querySelector('[data-codex-submit]')!.hasAttribute('hidden')).toBe(false);

        document.querySelector<HTMLButtonElement>('[data-codex-all]')!.click();
        document.querySelector<HTMLOptionElement>('[data-codex-tools] option[value="compact"]')!.selected = true;
        await dialog.submit();
        expect(migrateMock).toHaveBeenCalledWith('codex', ['codex_one'], '/current', 'compact');
        expect((window as any).settingAPI.completeAgentMigration).toHaveBeenCalledWith({ skills: true });
        expect(order).toEqual(['migrate', 'settings']);
        expect(document.querySelector('[data-codex-status]')!.textContent).toContain('新建 1');
        expect(document.querySelector('[data-codex-status]')!.textContent).toContain('Skill 新增 1');
        expect(document.querySelector('[data-codex-submit]')!.hasAttribute('hidden')).toBe(true);
        expect(document.querySelector('[data-codex-selection]')!.hasAttribute('hidden')).toBe(true);
        expect(document.querySelector<HTMLButtonElement>('[data-codex-close]')!.textContent).toBe('关闭');
        dialog.close();
        expect(document.querySelector('[data-codex-migration]')).toBeNull();
        expect((window as any).codexMigrationAPI.discard).not.toHaveBeenCalled();
    });

    test('stays on the source view when the native file picker is canceled and supports changing source', async () => {
        (window as any).codexMigrationAPI.preview.mockResolvedValueOnce(null).mockResolvedValueOnce({
            token: 'mem',
            workspace: '/ws',
            auto: false,
            entries: [{ id: 'memory_1', name: 'MEMORY.md', messageCount: 0 }]
        });
        const dialog = open();
        (document.querySelector('[data-codex-source="files"]') as HTMLButtonElement).click();
        await flush();
        expect(dialog.stage).toBe('source');
        expect(document.querySelector('[data-codex-source-view]')!.hasAttribute('hidden')).toBe(false);
        expect(document.querySelector<HTMLButtonElement>('[data-codex-source="scan"]')!.disabled).toBe(false);

        (document.querySelector('[data-codex-source="memory"]') as HTMLButtonElement).click();
        await flush();
        expect((window as any).codexMigrationAPI.preview).toHaveBeenLastCalledWith('memory');
        expect(dialog.stage).toBe('selection');
        expect([...dialog.selected]).toEqual(['memory_1']);
        expect(document.body.textContent).toContain('项目记忆');

        document.querySelector<HTMLButtonElement>('[data-codex-back]')!.click();
        expect((window as any).codexMigrationAPI.discard).toHaveBeenCalledWith('mem');
        expect(dialog.stage).toBe('source');
        dialog.close();
    });

    test('keeps selections on migrate failure without running settings completion and allows retry', async () => {
        const errorText = '暂时无法保存导入的任务，请稍后重试。已保留你的选择。';
        (window as any).codexMigrationAPI.migrate.mockRejectedValueOnce(new Error(errorText)).mockResolvedValueOnce({
            created: 1,
            appended: 0,
            enriched: 0,
            skipped: 0,
            conflicts: 0,
            memories: 0,
            updated: 0,
            skills: 0,
            updatedSkills: 0
        });
        const dialog = open();
        (document.querySelector('[data-codex-source="scan"]') as HTMLButtonElement).click();
        await flush();
        document.querySelector<HTMLButtonElement>('[data-codex-all]')!.click();

        await dialog.submit();
        expect(document.querySelector('[data-codex-status]')!.textContent).toBe(errorText);
        expect((window as any).settingAPI.completeAgentMigration).not.toHaveBeenCalled();
        expect([...dialog.selected]).toEqual(['codex_one']);
        expect(dialog.stage).toBe('selection');

        await dialog.submit();
        expect((window as any).codexMigrationAPI.migrate).toHaveBeenCalledTimes(2);
        expect((window as any).settingAPI.completeAgentMigration).toHaveBeenCalledWith({ skills: false });
        expect(dialog.stage).toBe('done');
        dialog.close();
    });

    test('uses shared workspace picker and restores focus to the modal', async () => {
        const dialog = open();
        (document.querySelector('[data-codex-source="files"]') as HTMLButtonElement).click();
        await flush();
        pickWorkspace.mockImplementation(async () => {
            expect(document.querySelector('[data-codex-migration]')!.hasAttribute('hidden')).toBe(true);
            return '/chosen';
        });
        await dialog.chooseWorkspace();
        expect(pickWorkspace).toHaveBeenCalledWith(expect.objectContaining({ initialWorkspace: '/current' }));
        expect(document.querySelector('[data-codex-workspace]')!.textContent).toContain('/chosen');
        expect(document.querySelector('[data-codex-migration]')!.hasAttribute('hidden')).toBe(false);
        dialog.close();
    });

    test('settings row shows “从其他智能体迁移” with only a “从Codex迁移” button and localized English labels', () => {
        const panel = document.createElement('setting-panel') as any;
        panel.currentData = { task_config: {} };
        panel._t = translate;
        panel._renderShellSettings = () => '';
        panel.innerHTML = panel.renderTaskSection();
        const button = panel.querySelector('#task-codex-button') as HTMLButtonElement;
        const row = button.closest('.sp-toggle-row')!;
        expect(row.querySelector('.sp-toggle-label')!.textContent).toBe('从其他智能体迁移');
        expect(button.textContent).toBe('从Codex迁移');
        expect(row.querySelectorAll('button')).toHaveLength(1);

        panel._t = createRendererTranslator({ locale: 'en-US', resolved_locale: 'en-US' });
        panel.innerHTML = panel.renderTaskSection();
        const enButton = panel.querySelector('#task-codex-button') as HTMLButtonElement;
        expect(enButton.closest('.sp-toggle-row')!.querySelector('.sp-toggle-label')!.textContent).toBe(
            'Migrate from other agents'
        );
        expect(enButton.textContent).toBe('Migrate from Codex');
    });
});
