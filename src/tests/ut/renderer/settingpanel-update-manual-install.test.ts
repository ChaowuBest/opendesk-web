import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { createRendererTranslator } from '../../../renderer/locale.ts';

// 手动安装：ready 态由用户点「立即安装」触发安装（macOS 本地挂载 DMG 替换 .app，Windows 提交系统更新服务）；
// available 态（关闭自动下载后）由用户点「立即下载」显式拉取安装包
const MAC_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';
const WINDOWS_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

function setNavigatorUserAgent(userAgent: string): void {
    Object.defineProperty(globalThis, 'navigator', {
        value: { languages: ['zh-CN'], language: 'zh-CN', userAgent },
        configurable: true
    });
}

describe('setting-panel update section manual install rendering', () => {
    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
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
        setNavigatorUserAgent(MAC_USER_AGENT);

        await import('../../../renderer/components/settingpanel.js');
    });

    beforeEach(() => {
        setNavigatorUserAgent(MAC_USER_AGENT);
        document.body.innerHTML = '';
        delete (window as { updateAPI?: unknown }).updateAPI;
        window.notificationAPI = {
            sendNotification: jest.fn(async () => undefined)
        };
    });

    function createPanel(locale: string = 'zh-CN') {
        const panel = document.createElement('setting-panel') as any;
        panel.currentData = {
            locale,
            resolved_locale: locale,
            gui_config: {},
            debug: {},
            environ: {},
            applications: {},
            providers: [],
            models: []
        };
        panel.gatewayHostOptions = [];
        panel.appVersion = '0.3.7';
        panel._t = createRendererTranslator(panel.currentData);
        return panel;
    }

    function renderUpdateSectionForStatus(panel: any, status: string) {
        panel.updateState = {
            status,
            version: '0.3.8',
            installerPath: '/cache/opendesk-darwin-arm64-0.3.8.dmg',
            activeTaskCount: 0
        };
        panel.innerHTML = panel.renderUpdateSection();
        return {
            statusText: panel.querySelector('.sp-toggle-desc')?.textContent?.trim() || '',
            action: panel.querySelector('#software-update-action') as HTMLButtonElement
        };
    }

    function renderReadySection(panel: any) {
        return renderUpdateSectionForStatus(panel, 'ready');
    }

    test('ready on macOS shows manual install guidance with an enabled install button', () => {
        const panel = createPanel('zh-CN');
        const { statusText, action } = renderReadySection(panel);

        expect(statusText).toContain('0.3.8');
        expect(statusText).toContain('可立即安装');
        expect(action.textContent).toContain('立即安装');
        expect(action.disabled).toBe(false);
    });

    test('installing on macOS uses the dedicated in-app copy without background wording', () => {
        const panel = createPanel('zh-CN');
        const { statusText, action } = renderUpdateSectionForStatus(panel, 'installing');

        expect(statusText).toContain('正在安装 0.3.8');
        expect(statusText).not.toContain('后台');
        expect(action.disabled).toBe(true);
    });

    test('ready on Windows shows the same manual install guidance with an enabled install button', () => {
        setNavigatorUserAgent(WINDOWS_USER_AGENT);
        const panel = createPanel('zh-CN');
        const { statusText, action } = renderReadySection(panel);

        // Windows 与 macOS 一致：下载完成后停在 ready 等用户点「立即安装」，不再后台自动安装
        expect(statusText).toContain('可立即安装');
        expect(action.textContent).toContain('立即安装');
        expect(action.disabled).toBe(false);
    });

    test('available state announces the new version with a download button', () => {
        const panel = createPanel('zh-CN');
        const { statusText, action } = renderUpdateSectionForStatus(panel, 'available');

        // 关闭自动下载后：检测到新版本只提示，由用户显式下载
        expect(statusText).toContain('0.3.8');
        expect(statusText).toContain('发现新版本');
        expect(action.textContent).toContain('立即下载');
        expect(action.disabled).toBe(false);
    });

    test('available state renders the download guidance in the English locale', () => {
        const panel = createPanel('en-US');
        const { statusText, action } = renderUpdateSectionForStatus(panel, 'available');

        expect(statusText).toContain('available for download');
        expect(action.textContent).toContain('Download Now');
    });

    test('clicking the action in the available state downloads the update explicitly', async () => {
        const panel = createPanel('zh-CN');
        const { action } = renderUpdateSectionForStatus(panel, 'available');
        panel._bindUpdateEvent();
        const download = jest.fn(async () => ({ status: 'ready', version: '0.3.8' }));
        const check = jest.fn(async () => ({ status: 'ready', version: '0.3.8' }));
        (window as unknown as { updateAPI: unknown }).updateAPI = { download, check, applyManual: jest.fn() };

        action.click();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(download).toHaveBeenCalledTimes(1);
        expect(check).not.toHaveBeenCalled();
        expect(panel.updateState).toMatchObject({ status: 'ready' });
    });

    test('the auto-download toggle defaults to checked and reflects the stored setting', () => {
        const panel = createPanel('zh-CN');
        // 真实面板构造时 updateState 初始为 unsupported（renderUpdateSection 空串），
        // getState 之后至少是 idle；available 勾选项在所有非 unsupported 状态下常驻
        panel.updateState = { status: 'idle' };
        panel.innerHTML = panel.renderUpdateSection();
        let toggle = panel.querySelector('#update-auto-download-toggle') as HTMLInputElement;

        // 默认开启：未设置视为 true（linkedom 未实现 input.checked property，用 attribute 断言）
        expect(toggle).not.toBeNull();
        expect(toggle.hasAttribute('checked')).toBe(true);

        panel.currentData.gui_config.update_auto_download = false;
        panel.innerHTML = panel.renderUpdateSection();
        toggle = panel.querySelector('#update-auto-download-toggle') as HTMLInputElement;
        expect(toggle.hasAttribute('checked')).toBe(false);
    });

    test('turning off the auto-download toggle persists update_auto_download', async () => {
        const panel = createPanel('zh-CN');
        panel.updateState = { status: 'idle' };
        panel.innerHTML = panel.renderUpdateSection();
        panel._bindUpdateEvent();
        const saveSettingObjectDetailed = jest.fn(async () => ({ data: {}, sideEffectFailures: [] }));
        (window as unknown as { settingAPI: unknown }).settingAPI = {
            loadSettingObject: jest.fn(async () => ({ data: {} })),
            saveSettingObjectDetailed
        };

        const toggle = panel.querySelector('#update-auto-download-toggle') as HTMLInputElement;
        toggle.checked = false;
        toggle.dispatchEvent(new window.Event('change', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
        await Promise.resolve();

        expect(panel.currentData.gui_config.update_auto_download).toBe(false);
        expect(saveSettingObjectDetailed).toHaveBeenCalledWith(panel.currentData);
    });

    test('turning on the auto-download toggle triggers an immediate update check after saving', async () => {
        const panel = createPanel('zh-CN');
        panel.currentData.gui_config.update_auto_download = false;
        panel.updateState = { status: 'idle' };
        panel.innerHTML = panel.renderUpdateSection();
        panel._bindUpdateEvent();
        const saveSettingObjectDetailed = jest.fn(async () => ({ data: {}, sideEffectFailures: [] }));
        const check = jest.fn(async () => ({ status: 'ready', version: '0.3.8' }));
        (window as unknown as { settingAPI: unknown }).settingAPI = {
            loadSettingObject: jest.fn(async () => ({ data: {} })),
            saveSettingObjectDetailed
        };
        (window as unknown as { updateAPI: unknown }).updateAPI = {
            check,
            download: jest.fn(),
            applyManual: jest.fn()
        };

        const toggle = panel.querySelector('#update-auto-download-toggle') as HTMLInputElement;
        toggle.checked = true;
        toggle.dispatchEvent(new window.Event('change', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
        await Promise.resolve();

        expect(saveSettingObjectDetailed).toHaveBeenCalledTimes(1);
        // 检查必须发生在配置落盘之后：主进程 check 会现读开关，顺序颠倒会读到旧值
        expect(check.mock.invocationCallOrder[0]).toBeGreaterThan(
            saveSettingObjectDetailed.mock.invocationCallOrder[0]
        );
        expect(check).toHaveBeenCalledTimes(1);
        expect(panel.currentData.gui_config.update_auto_download).toBe(true);
        expect(panel.updateState).toMatchObject({ status: 'ready' });
    });

    test('turning on the toggle while an update is ready skips the redundant check', async () => {
        const panel = createPanel('zh-CN');
        panel.currentData.gui_config.update_auto_download = false;
        panel.updateState = { status: 'ready', version: '0.3.8', activeTaskCount: 0 };
        panel.innerHTML = panel.renderUpdateSection();
        panel._bindUpdateEvent();
        const saveSettingObjectDetailed = jest.fn(async () => ({ data: {}, sideEffectFailures: [] }));
        const check = jest.fn(async () => ({ status: 'idle' }));
        (window as unknown as { settingAPI: unknown }).settingAPI = {
            loadSettingObject: jest.fn(async () => ({ data: {} })),
            saveSettingObjectDetailed
        };
        (window as unknown as { updateAPI: unknown }).updateAPI = {
            check,
            download: jest.fn(),
            applyManual: jest.fn()
        };

        const toggle = panel.querySelector('#update-auto-download-toggle') as HTMLInputElement;
        toggle.checked = true;
        toggle.dispatchEvent(new window.Event('change', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
        await Promise.resolve();

        // ready 态（含 installed/busy 各态）：安装包已就绪或流程进行中，无需重新检查
        expect(check).not.toHaveBeenCalled();
        expect(panel.currentData.gui_config.update_auto_download).toBe(true);
    });

    test('the manual install guidance renders in the English locale', () => {
        const panel = createPanel('en-US');
        const { statusText, action } = renderReadySection(panel);

        expect(statusText).toContain('ready to install');
        expect(action.textContent).toContain('Install Now');
    });

    test('clicking the action installs the ready update locally instead of re-checking', async () => {
        const panel = createPanel('zh-CN');
        const { action } = renderReadySection(panel);
        panel._bindUpdateEvent();
        const applyManual = jest.fn(async () => true);
        const check = jest.fn(async () => ({ status: 'ready' }));
        (window as unknown as { updateAPI: unknown }).updateAPI = { applyManual, check };

        action.click();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(applyManual).toHaveBeenCalledTimes(1);
        expect(check).not.toHaveBeenCalled();
    });
});
