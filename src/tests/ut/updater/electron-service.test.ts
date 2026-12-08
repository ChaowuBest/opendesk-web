import { afterAll, beforeEach, expect, jest, test } from '@jest/globals';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

// updater 仅在 win32 启用（electron-service.ts updaterEnabled），测试进程模拟 Windows；
// arch 也一并固定，否则安装包架构断言在 x64/arm64 宿主机上结果不同
const realPlatform = process.platform;
const realArch = process.arch;
Object.defineProperty(process, 'platform', { value: 'win32' });
Object.defineProperty(process, 'arch', { value: 'x64' });
afterAll(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform });
    Object.defineProperty(process, 'arch', { value: realArch });
});

const installerBytes = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00]);

const platformFetch = jest.fn<(input: string | URL) => Promise<Response>>();

const feedHtml = `<!doctype html><html><body><ol class="release-list">
    <li data-release-category="stable-release"><article class="release-item">
        <span class="release-item__title">OpenDesk 0.3.8：代理更新测试</span>
        <div class="release-downloads">
            <a href="https://updates.example.test/opendesk-win-x86-0.3.8.exe">Windows x86 安装包</a>
            <a href="https://updates.example.test/opendesk-win-arm64-0.3.8.exe">Windows ARM64 安装包</a>
        </div>
    </article></li>
</ol></body></html>`;

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-updater-service-'));

jest.unstable_mockModule('electron', () => ({
    app: {
        isPackaged: true,
        getVersion: () => '0.3.7',
        getPath: () => userDataDir
    },
    ipcMain: { handle: jest.fn() },
    shell: { openPath: jest.fn() }
}));

jest.unstable_mockModule('../../../main/aikernel/states/global.js', () => ({
    GlobalState: {
        getInstance: () => ({
            taskManagerState: {
                tasks: [],
                getTask: () => undefined,
                flushAllPendingSaves: async () => undefined
            }
        })
    }
}));

jest.unstable_mockModule('../../../main/utils/electron-ipc.js', () => ({
    safeSendToWebContents: jest.fn()
}));

const settingData = { gui_config: { update_auto_download: true } };
jest.unstable_mockModule('../../../main/utils/setting.js', () => ({
    Setting: {
        getInstance: () => ({ getData: () => settingData })
    }
}));

const submitUpdateToService = jest.fn(async () => ({
    protocolVersion: 1,
    requestId: crypto.randomUUID(),
    status: 'installed' as const,
    code: 'installed',
    updatedAtUtc: new Date().toISOString()
}));
const reportUpdateHealthToService = jest.fn(async () => ({
    protocolVersion: 1,
    requestId: crypto.randomUUID(),
    status: 'ok' as const,
    code: 'health_recorded',
    updatedAtUtc: new Date().toISOString()
}));

jest.unstable_mockModule('../../../main/updater/update-service-client.js', () => ({
    submitUpdateToService,
    reportUpdateHealthToService
}));

jest.unstable_mockModule('../../../platforms/base.js', () => ({
    getPlatform: () => ({ fetch: platformFetch })
}));

const { registerElectronUpdateService } = await import('../../../main/updater/electron-service.js');

async function waitForStatus(coordinator: { getState: () => { status: string } }, status: string): Promise<void> {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        if (coordinator.getState().status === status) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`update state did not reach "${status}" in time: ${JSON.stringify(coordinator.getState())}`);
}

beforeEach(() => {
    platformFetch.mockReset();
    submitUpdateToService.mockClear();
    reportUpdateHealthToService.mockClear();
    // 默认视为开启自动下载；需要关闭的用例自行覆盖
    settingData.gui_config.update_auto_download = true;
    // 清理上一个用例留下的缓存态，保证用例间互不影响
    fs.rmSync(path.join(userDataDir, 'Cache'), { recursive: true, force: true });
    process.env.OPENDESK_UPDATE_FORCE_ENABLE = '1';
    process.env.OPENDESK_UPDATE_FEED_URL = 'https://updates.example.test/news/';
    delete process.env.OPENDESK_UPDATE_TEST_INSTALLER;
});

function mockReleaseResponses(): void {
    platformFetch.mockImplementation(async (input) => {
        const url = input instanceof URL ? input.href : String(input);
        if (url.endsWith('/news/')) {
            return new Response(feedHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } });
        }
        return new Response(installerBytes, {
            headers: { 'content-type': 'application/octet-stream', 'content-length': String(installerBytes.length) }
        });
    });
}

test('updater downloads through the platform proxy fetch and installs only after user confirmation', async () => {
    mockReleaseResponses();

    const coordinator = registerElectronUpdateService({
        getMainWindow: () => null,
        prepareWindowsForQuit: async () => true,
        quitForRestart: () => undefined,
        logInfo: () => undefined,
        logError: (message) => throwOnErrorLog(message)
    });
    expect(coordinator).toBeDefined();

    // 注册链路只到 ready：下载校验完成后停在 ready 等用户点「立即安装」
    await waitForStatus(coordinator!, 'ready');
    expect(submitUpdateToService).not.toHaveBeenCalled();

    const fetchedUrls = platformFetch.mock.calls.map((call) =>
        call[0] instanceof URL ? call[0].href : String(call[0])
    );
    expect(fetchedUrls).toEqual([
        'https://updates.example.test/news/',
        'https://updates.example.test/opendesk-win-x86-0.3.8.exe'
    ]);

    // 下载链路真实落盘：ready 记录指向缓存目录中的安装包，且 sha256 与 mock 下载内容一致
    const expectedInstallerPath = path.join(userDataDir, 'Cache', 'opendesk-win-x86-0.3.8.exe');
    expect(coordinator!.getState()).toMatchObject({ status: 'ready', version: '0.3.8' });
    expect(fs.existsSync(expectedInstallerPath)).toBe(true);
    expect(fs.existsSync(path.join(userDataDir, 'Cache', 'ready.json'))).toBe(true);

    // 用户确认后才提交系统更新服务，成功进入 installed
    expect(await coordinator!.applyManualUpdate()).toBe(true);
    expect(submitUpdateToService).toHaveBeenCalledTimes(1);
    const submittedRecord = jest.mocked(submitUpdateToService).mock.calls[0][0];
    expect(submittedRecord.installerPath).toBe(expectedInstallerPath);
    expect(submittedRecord.version).toBe('0.3.8');
    expect(submittedRecord.sha256).toBe(crypto.createHash('sha256').update(installerBytes).digest('hex'));

    // 应用更新后安装包与 ready 记录按设计被消费
    expect(fs.existsSync(expectedInstallerPath)).toBe(false);
    expect(fs.existsSync(path.join(userDataDir, 'Cache', 'ready.json'))).toBe(false);
    expect(coordinator!.getState().status).toBe('installed');
}, 15000);

test('restarting the app keeps the downloaded package waiting for user confirmation', async () => {
    mockReleaseResponses();
    const registrationOptions = {
        getMainWindow: () => null,
        prepareWindowsForQuit: async () => true,
        quitForRestart: () => undefined,
        logInfo: () => undefined,
        logError: (message: string) => throwOnErrorLog(message)
    };

    const first = registerElectronUpdateService(registrationOptions);
    await waitForStatus(first!, 'ready');

    // 模拟重启：同一缓存目录上重新注册，restore 只恢复 ready，不会自动提交服务
    const second = registerElectronUpdateService(registrationOptions);
    await waitForStatus(second!, 'ready');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(submitUpdateToService).not.toHaveBeenCalled();
    expect(second!.getState()).toMatchObject({ status: 'ready', version: '0.3.8' });

    // 用户确认后安装继续可用
    expect(await second!.applyManualUpdate()).toBe(true);
    expect(submitUpdateToService).toHaveBeenCalledTimes(1);
    expect(second!.getState().status).toBe('installed');
}, 15000);

test('disabling auto download skips automatic checks and downloads on demand', async () => {
    settingData.gui_config.update_auto_download = false;
    mockReleaseResponses();

    const coordinator = registerElectronUpdateService({
        getMainWindow: () => null,
        prepareWindowsForQuit: async () => true,
        quitForRestart: () => undefined,
        logInfo: () => undefined,
        logError: (message) => throwOnErrorLog(message)
    });
    expect(coordinator).toBeDefined();

    // 关闭自动下载后启动不做任何自动检查
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(coordinator!.getState().status).toBe('idle');
    expect(platformFetch).not.toHaveBeenCalled();

    // 手动「检查更新」只提示新版本（available），不拉安装包
    expect((await coordinator!.checkForUpdates()).status).toBe('available');
    expect(coordinator!.getState()).toMatchObject({ status: 'available', version: '0.3.8' });
    expect(fs.existsSync(path.join(userDataDir, 'Cache', 'opendesk-win-x86-0.3.8.exe'))).toBe(false);

    // 用户显式下载后进入 ready，确认安装后完成升级
    expect((await coordinator!.downloadUpdate()).status).toBe('ready');
    expect(coordinator!.getState()).toMatchObject({ status: 'ready', version: '0.3.8' });
    expect(await coordinator!.applyManualUpdate()).toBe(true);
    expect(submitUpdateToService).toHaveBeenCalledTimes(1);
}, 15000);

function throwOnErrorLog(message: string): void {
    throw new Error(`unexpected updater error log: ${message}`);
}
