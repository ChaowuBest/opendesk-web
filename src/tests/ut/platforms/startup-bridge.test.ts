import { afterAll, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const windowsLoginPath = /\s/.test(process.execPath) ? `"${process.execPath}"` : process.execPath;
const entry = {
    name: 'electron.app.opendesk',
    scope: 'user',
    path: process.execPath,
    args: [] as string[],
    enabled: true
};
const handlers = new Map<string, (...args: any[]) => Promise<any>>();
const app = {
    isPackaged: true,
    getLoginItemSettings: jest.fn(() => ({
        openAtLogin: true,
        executableWillLaunchAtLogin: true,
        launchItems: [entry]
    })),
    setLoginItemSettings: jest.fn()
};
const arktsCall = jest.fn(async (method: string) =>
    method === 'peek' ? JSON.stringify({ status: 'ok', enabled: true }) : 1
);
jest.unstable_mockModule('electron', () => ({
    app,
    ipcMain: { handle: (name: string, handler: any) => handlers.set(name, handler) },
    // win32 bridge 的快速截图模块会顶层引入这些 API；本套用例不触发遮罩，给空实现即可。
    BrowserWindow: class {},
    clipboard: { writeImage: () => undefined },
    desktopCapturer: { getSources: jest.fn(async () => []) },
    screen: {
        getCursorScreenPoint: () => ({ x: 0, y: 0 }),
        getDisplayNearestPoint: () => ({})
    }
}));
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
jest.unstable_mockModule('../../../main/utils/logger.js', () => ({ logger }));
jest.unstable_mockModule('../../../platforms/bridges/darwin/speech.js', () => ({ DarwinSpeechKit: class {} }));
jest.unstable_mockModule('../../../platforms/bridges/harmonyos/speech.js', () => ({ HarmonyOSSpeechKit: class {} }));
jest.unstable_mockModule('../../../platforms/bridges/harmonyos/database.js', () => ({
    HarmonyOSDatabaseKit: class {}
}));
jest.unstable_mockModule('../../../platforms/bridges/harmonyos/account.js', () => ({
    HarmonyOSHuaweiAccountKit: class {}
}));
jest.unstable_mockModule('../../../platforms/bridges/harmonyos/arkts.js', () => ({
    hasArkTSAdapter: () => true,
    callArkTS: arktsCall,
    EtsBridgeMethods: {
        STARTUP_STATUS_START: 'status',
        STARTUP_SETTINGS_START: 'settings',
        STARTUP_RESULT_PEEK: 'peek'
    }
}));
let registerNativeBridge: typeof import('../../../platforms/bridges/main.js').registerNativeBridge;
let NativeBridgeProxy: typeof import('../../../platforms/bridges/renderer.js').NativeBridgeProxy;
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const originalConfigHome = process.env.XDG_CONFIG_HOME;
const originalDebugMode = process.env.OPENDESK_DEBUG_MODE;
const configHome = mkdtempSync(path.join(tmpdir(), 'opendesk-startup-bridge-'));
beforeAll(async () => {
    ({ registerNativeBridge } = await import('../../../platforms/bridges/main.js'));
    ({ NativeBridgeProxy } = await import('../../../platforms/bridges/renderer.js'));
    (globalThis as any).window = {
        native: {
            call: async (method: string, ...args: any[]) =>
                (await handlers.get('native:call')!({}, method, ...args)).data
        }
    };
    process.env.XDG_CONFIG_HOME = configHome;
});
beforeEach(() => {
    app.isPackaged = true;
    delete process.env.OPENDESK_DEBUG_MODE;
    jest.clearAllMocks();
});
afterAll(() => {
    Object.defineProperty(process, 'platform', originalPlatform);
    if (originalConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = originalConfigHome;
    if (originalDebugMode === undefined) delete process.env.OPENDESK_DEBUG_MODE;
    else process.env.OPENDESK_DEBUG_MODE = originalDebugMode;
    delete (globalThis as any).window;
    rmSync(configHome, { recursive: true, force: true });
});

test.each(['darwin', 'win32', 'linux', 'openharmony'])(
    '%s startup uses the existing renderer proxy and native:call dispatcher',
    async (platform) => {
        Object.defineProperty(process, 'platform', { value: platform });
        registerNativeBridge();
        const kit = await new NativeBridgeProxy().getStartupKit();
        expect(await kit.getState()).toEqual({
            supported: true,
            enabled: platform !== 'linux',
            mode: platform === 'openharmony' ? 'system-settings' : 'toggle'
        });
        await kit.delegateSetting(platform === 'openharmony' ? undefined : false);
        if (platform === 'openharmony') {
            expect(arktsCall).toHaveBeenCalledWith('settings', 'number');
            expect(app.setLoginItemSettings).not.toHaveBeenCalled();
        } else if (platform !== 'linux') {
            expect(app.setLoginItemSettings).toHaveBeenCalledWith({
                openAtLogin: false,
                ...(platform === 'win32' ? { name: entry.name, path: windowsLoginPath, args: [] } : {})
            });
        }
        expect([...handlers.keys()]).toEqual(['native:call']);
    }
);

test.each(['darwin', 'win32', 'linux', 'openharmony'])(
    '%s debug instances can query and delegate real startup APIs',
    async (platform) => {
        Object.defineProperty(process, 'platform', { value: platform });
        process.env.OPENDESK_DEBUG_MODE = '1';
        registerNativeBridge();
        const kit = await new NativeBridgeProxy().getStartupKit();
        expect((await kit.getState()).supported).toBe(true);
        await kit.delegateSetting(platform === 'openharmony' ? undefined : false);
        if (platform === 'openharmony') expect(arktsCall).toHaveBeenCalledWith('settings', 'number');
        else if (platform !== 'linux')
            expect(app.setLoginItemSettings).toHaveBeenCalledWith({
                openAtLogin: false,
                ...(platform === 'win32' ? { name: 'OpenDesk.Debug', path: windowsLoginPath, args: [] } : {})
            });
    }
);

test.each(['darwin', 'win32', 'linux', 'openharmony'])(
    '%s unpackaged debug instances reach native startup APIs',
    async (platform) => {
        Object.defineProperty(process, 'platform', { value: platform });
        app.isPackaged = false;
        process.env.OPENDESK_DEBUG_MODE = 'true';
        registerNativeBridge();
        const kit = await new NativeBridgeProxy().getStartupKit();
        expect((await kit.getState()).supported).toBe(true);
        await kit.delegateSetting(platform === 'openharmony' ? undefined : false);
        if (platform === 'openharmony') expect(arktsCall).toHaveBeenCalledWith('settings', 'number');
        else if (platform !== 'linux') expect(app.setLoginItemSettings).toHaveBeenCalledTimes(1);
    }
);

test('unpackaged Windows cleanup keeps the Electron development name separate', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    app.isPackaged = false;
    registerNativeBridge();
    const kit = await new NativeBridgeProxy().getStartupKit();
    await kit.delegateSetting(false);
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({
        openAtLogin: false,
        name: 'electron.app.Electron',
        path: windowsLoginPath,
        args: []
    });
});

test('invalid IPC arguments never reach the operating system', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    registerNativeBridge();
    await expect(handlers.get('native:call')!({}, 'startupKit:delegateSetting', 'false')).rejects.toThrow(TypeError);
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
});

test('Harmony delegation rejects a toggle request instead of silently discarding the desired state', async () => {
    Object.defineProperty(process, 'platform', { value: 'openharmony' });
    registerNativeBridge();
    const kit = await new NativeBridgeProxy().getStartupKit();
    await expect(kit.delegateSetting(true)).rejects.toThrow(TypeError);
    expect(arktsCall).not.toHaveBeenCalled();
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
});

test('unpackaged Electron cannot enable startup after shared dispatch extraction', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    app.isPackaged = false;
    registerNativeBridge();
    await expect(handlers.get('native:call')!({}, 'startupKit:delegateSetting', true)).rejects.toThrow(
        'STARTUP_DEV_MODE'
    );
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
});

test('Windows diagnostics identify a disabled entry without logging its arguments', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    registerNativeBridge();
    const kit = await new NativeBridgeProxy().getStartupKit();
    const disabled = {
        openAtLogin: true,
        executableWillLaunchAtLogin: true,
        launchItems: [
            { ...entry, enabled: false },
            { ...entry, name: 'Other', args: ['secret-value'] }
        ]
    };
    app.getLoginItemSettings
        .mockReturnValueOnce({ openAtLogin: false, executableWillLaunchAtLogin: false, launchItems: [] })
        .mockReturnValueOnce(disabled);
    await kit.delegateSetting(true);
    const message = logger.warn.mock.calls.find(([line]) => String(line).startsWith('[WindowsStartup]'))?.[0];
    expect(message).toBeDefined();
    expect(message).not.toContain('secret-value');
    expect(JSON.parse(String(message).slice('[WindowsStartup] '.length))).toMatchObject({
        requested: true,
        executable: process.execPath,
        before: { openAtLogin: false },
        after: {
            openAtLogin: true,
            executableWillLaunchAtLogin: true,
            otherEntryEnabled: true,
            reason: 'windows-disabled',
            launchItems: [
                { name: entry.name, matchesEntry: true, enabled: false, argCount: 0 },
                { name: 'Other', matchesEntry: false, enabled: true, argCount: 1 }
            ]
        }
    });
});

test('Windows native read and write failures reach the file logger with the failing operation', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    registerNativeBridge();
    const kit = await new NativeBridgeProxy().getStartupKit();
    app.getLoginItemSettings.mockImplementationOnce(() => {
        throw new Error('read denied');
    });
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
        expect(await kit.getState()).toMatchObject({ enabled: null, reason: 'unavailable' });
    } finally {
        spy.mockRestore();
    }
    expect(logger.error).toHaveBeenCalledWith(expect.stringMatching(/WindowsStartup.*read.*read denied/));
    app.setLoginItemSettings.mockImplementationOnce(() => {
        throw new Error('write denied');
    });
    await expect(kit.delegateSetting(true)).rejects.toThrow('write denied');
    expect(logger.error).toHaveBeenCalledWith(expect.stringMatching(/WindowsStartup.*write.*write denied/));
});

test('a comparison with the old unquoted lookup is diagnostic only', async () => {
    const executable = 'C:\\Program Files\\OpenDesk\\opendesk.exe';
    const { WindowsStartupKit } = await import('../../../platforms/bridges/win32/startup.js');
    const kit = new WindowsStartupKit(app as any, executable);
    app.getLoginItemSettings
        .mockReturnValueOnce({
            openAtLogin: true,
            executableWillLaunchAtLogin: true,
            launchItems: [{ ...entry, path: executable }]
        })
        .mockReturnValueOnce({ openAtLogin: true, executableWillLaunchAtLogin: false, launchItems: [] });
    expect((await kit.getState()).enabled).toBe(true);
    expect(app.getLoginItemSettings).toHaveBeenLastCalledWith({ path: executable, args: [] });
    expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('"unquoted":{"openAtLogin":true,"executableWillLaunchAtLogin":false')
    );
    app.getLoginItemSettings
        .mockReturnValueOnce({
            openAtLogin: true,
            executableWillLaunchAtLogin: true,
            launchItems: [{ ...entry, path: executable }]
        })
        .mockImplementationOnce(() => {
            throw new Error('comparison failed');
        });
    expect((await kit.getState()).enabled).toBe(true);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('comparison failed'));
});

test('a failed diagnostic read cannot prevent a change or make a successful write throw', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    registerNativeBridge();
    const kit = await new NativeBridgeProxy().getStartupKit();
    const fail = () => {
        throw Object.assign(new Error('access denied'), { code: 'EACCES' });
    };
    app.getLoginItemSettings.mockImplementationOnce(fail).mockImplementationOnce(fail);
    await kit.delegateSetting(true);
    expect(app.setLoginItemSettings).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('EACCES'));
});
