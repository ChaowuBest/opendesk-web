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

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { app, ipcMain } from 'electron';
import { GlobalState } from '../aikernel/states/global.js';
import { Setting } from '../utils/setting.js';
import { safeSendToWebContents } from '../utils/electron-ipc.js';
import { getPlatform } from '../../platforms/base.js';
import { isValidVersion } from '../utils/version.js';
import { UpdateCoordinator } from './coordinator.js';
import {
    DEFAULT_UPDATE_FEED_URL,
    UPDATE_CHECK_INTERVAL_MS,
    UPDATE_PACKAGE_TRUST_MODE,
    resolveUpdateCacheDirectory
} from './config.js';
import { copyLocalInstaller, downloadInstaller } from './download.js';
import { createMacInstallRunner, installFromDmg, resolveAppBundlePath } from './mac-install.js';
import {
    fetchLatestRelease,
    fetchReleaseNotesForVersion,
    type UpdaterTargetArch,
    type UpdaterTargetPlatform
} from './release-feed.js';
import { resolveUpdateRelaunchCommand } from './restart.js';
import { reportUpdateHealthToService, submitUpdateToService } from './update-service-client.js';
import { verifyUpdateInstaller } from './verification.js';
import { hasPreviewedReleaseNotes, markReleaseNotesSeen } from './whats-new.js';
import type { ReadyUpdateRecord, UpdateState } from './types.js';

export interface ElectronUpdateServiceOptions {
    getMainWindow: () => Electron.BrowserWindow | null;
    prepareWindowsForQuit: () => Promise<boolean>;
    quitForRestart: () => void;
    logInfo: (message: string) => void;
    logError: (message: string) => void;
}

function getActiveTaskIds(): string[] {
    return GlobalState.getInstance()
        .taskManagerState.tasks.filter((task) => task.task_status === 'running' || task.task_status === 'waiting')
        .map((task) => task.task_id);
}

function updaterEnabled(): boolean {
    return (
        (process.platform === 'win32' || process.platform === 'darwin') &&
        (app.isPackaged || process.env.OPENDESK_UPDATE_FORCE_ENABLE === '1')
    );
}

function updaterTargetPlatform(): UpdaterTargetPlatform {
    return process.platform === 'darwin' ? 'darwin' : 'win32';
}

function updaterTargetArch(): UpdaterTargetArch {
    return process.arch === 'arm64' ? 'arm64' : 'x64';
}

// macOS 二期：挂载已下载校验的 DMG，用 ditto 原位替换当前 .app bundle（失败自动回滚）
function installReadyDmg(record: ReadyUpdateRecord): Promise<void> {
    const appBundlePath = resolveAppBundlePath(process.execPath);
    if (!appBundlePath) {
        throw new Error('OpenDesk is not running from an application bundle');
    }
    // mkdtemp 生成唯一挂载点，避免与用户已挂载的同名卷冲突
    const mountPoint = fs.mkdtempSync(path.join(app.getPath('temp'), 'opendesk-update-'));
    return installFromDmg({
        dmgPath: record.installerPath,
        appBundlePath,
        mountPoint,
        runner: createMacInstallRunner()
    }).finally(() => {
        void fs.promises.rm(mountPoint, { recursive: true, force: true }).catch(() => undefined);
    });
}

/**
 * Node 全局 fetch（undici）不读取 HTTP_PROXY/HTTPS_PROXY，也不经过 Chromium
 * 网络栈，内网代理环境下会直连失败。updater 的所有网络请求必须走平台
 * fetch（session.setProxy，none/system/custom 三种代理模式均已覆盖）。
 *
 * 参数取 `string | URL | Request`（即 RequestInfo | URL），以便本函数可直接
 * 作为 `typeof fetch` 传给 download.ts / release-feed.ts 的 fetchImpl；
 * 平台 fetch 只接受 `string | URL`，因此 Request 输入按其 url 转发。
 */
function platformProxyFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    if (input instanceof Request) {
        return getPlatform().fetch(input.url, init);
    }
    return getPlatform().fetch(input, init);
}

/**
 * What's New：启动流程独立判定，与自动更新升级流程（coordinator）解耦，全平台注册。
 * 无条目 / 断网 / 拉取失败统一按"无更新说明"返回，通用弹窗仍会展示；
 * 通道名保留 updater: 前缀以便 preload 归口 updateAPI。
 * seen 账本必须落在 userData 根目录：Cache 子目录会被运行环境清理（鸿蒙PC每次启动
 * 清空），持久状态放进缓存目录会导致每次启动都误判未预览过而重弹。
 */
function registerWhatsNewHandlers(userDataDirectory: string, feedUrl: string): void {
    ipcMain.handle('updater:getPendingReleaseNotes', async () => {
        const version = app.getVersion();
        if (await hasPreviewedReleaseNotes(userDataDirectory, version)) {
            return { status: 'ok', data: undefined };
        }
        let notes: string | undefined;
        try {
            notes = await fetchReleaseNotesForVersion(feedUrl, version, platformProxyFetch);
        } catch {
            notes = undefined;
        }
        return { status: 'ok', data: { version, notes } };
    });
    ipcMain.handle('updater:dismissReleaseNotes', async () => {
        await markReleaseNotesSeen(userDataDirectory, app.getVersion());
        return { status: 'ok', data: true };
    });
    // 设置页"查看版本说明"按钮：按指定版本拉取更新内容，与 seen 记录无关，
    // 因此不读 hasPreviewedReleaseNotes 也不落 markReleaseNotesSeen。
    ipcMain.handle('updater:getReleaseNotes', async (_event, version: unknown) => {
        if (typeof version !== 'string' || version.trim() === '' || !isValidVersion(version)) {
            throw new Error('A version is required to fetch release notes');
        }
        let notes: string | undefined;
        try {
            notes = await fetchReleaseNotesForVersion(feedUrl, version, platformProxyFetch);
        } catch {
            notes = undefined;
        }
        return { status: 'ok', data: { version, notes } };
    });
}

export function registerElectronUpdateService(options: ElectronUpdateServiceOptions): UpdateCoordinator | undefined {
    const stateDirectory = resolveUpdateCacheDirectory(app.getPath('userData'));
    const feedUrl = process.env.OPENDESK_UPDATE_FEED_URL || DEFAULT_UPDATE_FEED_URL;
    registerWhatsNewHandlers(app.getPath('userData'), feedUrl);
    if (!updaterEnabled()) {
        ipcMain.handle('updater:getState', () => ({
            status: 'ok',
            data: { status: 'unsupported' } satisfies UpdateState
        }));
        ipcMain.handle('updater:check', () => ({
            status: 'ok',
            data: { status: 'unsupported' } satisfies UpdateState
        }));
        ipcMain.handle('updater:download', () => ({
            status: 'ok',
            data: { status: 'unsupported' } satisfies UpdateState
        }));
        ipcMain.handle('updater:restart', () => ({ status: 'ok', data: false }));
        ipcMain.handle('updater:applyManual', () => ({ status: 'ok', data: false }));
        return undefined;
    }

    // 软件更新统一走「用户确认安装」：下载校验完成停在 ready，
    // macOS 由本地替换 .app（installManually），Windows 由系统更新服务（applyManualUpdate 内提交），
    // 未确认时即使重启应用也保持当前版本
    const manualInstall = true;
    const darwin = process.platform === 'darwin';
    const installerExtension = darwin ? '.dmg' : '.exe';
    // 读取用户设置里的自动下载开关（默认开启）；关闭后所有自动检查与下载都停
    const isAutoUpdateDownloadEnabled = () =>
        Setting.getInstance().getData().gui_config?.update_auto_download !== false;
    const allowUnverified = process.env.OPENDESK_UPDATE_ALLOW_UNVERIFIED === '1';
    const localTestInstaller = process.env.OPENDESK_UPDATE_TEST_INSTALLER;
    const localTestVersion = process.env.OPENDESK_UPDATE_TEST_VERSION;
    const trustedSignerSubjects = process.env.OPENDESK_UPDATE_SIGNER_SUBJECTS?.split(',')
        .map((subject) => subject.trim())
        .filter(Boolean);
    let lastBroadcastStatus = '';

    const coordinator = new UpdateCoordinator({
        currentVersion: app.getVersion(),
        stateDirectory,
        manualInstall,
        installerExtension,
        // 仅 macOS 有本地安装实现（挂载 DMG 替换 .app bundle）；Windows 交由系统更新服务
        installManually: darwin ? installReadyDmg : undefined,
        // 用户关闭自动下载（update_auto_download）后：自动检查不再执行，
        // 手动「检查更新」也只进入 available 提示，安装包由用户显式下载
        autoDownload: isAutoUpdateDownloadEnabled,
        fetchRelease: async () => {
            if (!localTestInstaller)
                return fetchLatestRelease(
                    feedUrl,
                    platformProxyFetch,
                    30_000,
                    UPDATE_PACKAGE_TRUST_MODE,
                    updaterTargetArch(),
                    updaterTargetPlatform()
                );
            if (!allowUnverified || !localTestVersion) {
                throw new Error(
                    'A local update test requires OPENDESK_UPDATE_TEST_VERSION and OPENDESK_UPDATE_ALLOW_UNVERIFIED=1'
                );
            }
            const stat = await fs.promises.stat(localTestInstaller);
            return {
                version: localTestVersion,
                installerUrl: 'https://local-test.invalid/' + encodeURIComponent(path.basename(localTestInstaller)),
                installerName: path.basename(localTestInstaller),
                size: stat.size
            };
        },
        download: (release, destination, onProgress) =>
            localTestInstaller
                ? copyLocalInstaller(localTestInstaller, destination, onProgress, installerExtension)
                : downloadInstaller({
                      url: release.installerUrl,
                      destination,
                      expectedSize: release.size,
                      onProgress,
                      fetchImpl: platformProxyFetch
                  }),
        verify: (release, installerPath) =>
            verifyUpdateInstaller({
                installerPath,
                sha256: release.sha256,
                allowUnverified,
                trustMode: UPDATE_PACKAGE_TRUST_MODE,
                trustedSignerSubjects
            }),
        submitToService: submitUpdateToService,
        getActiveTasks: getActiveTaskIds,
        stopActiveTasks: async (taskIds) => {
            const taskManager = GlobalState.getInstance().taskManagerState;
            for (const taskId of taskIds) taskManager.getTask(taskId)?.stop('system');
        },
        flushState: () => GlobalState.getInstance().taskManagerState.flushAllPendingSaves(),
        prepareWindowsForQuit: options.prepareWindowsForQuit,
        relaunch: () => {
            if (darwin) {
                // macOS 二期：.app 已原位替换，重启同一路径即新版本
                app.relaunch();
                return;
            }
            const command = resolveUpdateRelaunchCommand(process.execPath, process.pid);
            if (!command.usesStableLauncher) {
                app.relaunch({ execPath: command.executablePath, args: [] });
                return;
            }
            const launcher = spawn(command.executablePath, command.arguments, {
                detached: true,
                stdio: 'ignore',
                windowsHide: true
            });
            launcher.unref();
        },
        quit: options.quitForRestart,
        onStateChanged: (state) => {
            const progressBucket =
                state.status === 'downloading' ? Math.floor(state.receivedBytes / (1024 * 1024)) : '';
            const broadcastStatus = `${state.status}:${'version' in state ? state.version : ''}:${progressBucket}`;
            if (broadcastStatus === lastBroadcastStatus) return;
            lastBroadcastStatus = broadcastStatus;
            const mainWindow = options.getMainWindow();
            if (mainWindow && !mainWindow.isDestroyed()) {
                safeSendToWebContents(mainWindow.webContents, 'updater:stateChanged', state);
            }
            if (state.status === 'error') options.logError(`[updater] ${state.code}: ${state.message}`);
        }
    });

    ipcMain.handle('updater:getState', () => ({ status: 'ok', data: coordinator.getState() }));
    ipcMain.handle('updater:check', async () => ({ status: 'ok', data: await coordinator.checkForUpdates() }));
    // available 态下用户显式请求下载（不受自动下载开关限制）
    ipcMain.handle('updater:download', async () => ({
        status: 'ok',
        data: await coordinator.downloadUpdate()
    }));
    ipcMain.handle('updater:restart', async () => ({
        status: 'ok',
        data: await coordinator.restartToApplyUpdate()
    }));
    // 用户确认安装：macOS 挂载 DMG 替换 .app，Windows 提交系统更新服务，成功后进入 installed 等待重启
    ipcMain.handle('updater:applyManual', async () => ({
        status: 'ok',
        data: await coordinator.applyManualUpdate()
    }));

    const reportHealthy = () => {
        if (darwin) return; // macOS 无 Windows 更新系统服务可上报
        void reportUpdateHealthToService(app.getVersion(), process.pid)
            .then((response) => {
                if (response.code === 'health_recorded' || response.code === 'cleanup_completed') {
                    options.logInfo(`[updater] ${response.code} for ${app.getVersion()}`);
                }
            })
            .catch((error) => {
                options.logError(
                    `[updater] health report failed: ${error instanceof Error ? error.message : String(error)}`
                );
            });
    };
    const mainWindow = options.getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.webContents.isLoadingMainFrame()) mainWindow.webContents.once('did-finish-load', reportHealthy);
        else reportHealthy();
    }

    void coordinator.restore().then((state) => {
        if (state.status === 'ready') {
            // 恢复就绪包后停在 ready 等用户确认：未点「立即安装」时即使重启也保持当前版本
            options.logInfo(`[updater] Restored downloaded update ${state.version}`);
            return;
        }
        if (!isAutoUpdateDownloadEnabled()) return; // 用户关闭自动下载：不做任何自动检查
        void coordinator.checkForUpdates();
    });
    setInterval(() => {
        if (!isAutoUpdateDownloadEnabled()) return; // 用户关闭自动下载：周期检查直接跳过
        void coordinator.checkForUpdates();
    }, UPDATE_CHECK_INTERVAL_MS).unref();
    return coordinator;
}
