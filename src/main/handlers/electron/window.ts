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

import path from 'node:path';
import { is } from '@electron-toolkit/utils';
import { app, BrowserWindow, clipboard, type IpcMain } from 'electron';
import { ApplicationRegistry } from '../../applications/registry.js';
import { logger } from '../../utils/logger.js';
import { DisplayZoomSync } from '../../windows/display-zoom-sync.js';
import { normalizeShadowResizeDirection } from '../../windows/linux-window-shadow.js';
import {
    endShadowResizeSession,
    startShadowResizeSession,
    updateShadowResizeSession,
    type ShadowResizeDriver
} from '../../windows/shadow-resize.js';
import {
    endWindowDragSession,
    startWindowDragSession,
    updateWindowDragSession,
    type WindowDragDriver
} from '../../windows/window-drag.js';

export interface ElectronRendererHeartbeatHandlerOptions {
    getMainWindow: () => BrowserWindow | null;
    onHeartbeat: () => void;
}

// renderer 心跳上报，主进程据此判断 renderer 是否冻结（详见 window-recovery.ts）。
// 心跳不携带内容，仅证明 renderer 主线程仍在执行 JS。
export function registerElectronRendererHeartbeatHandler(
    ipcMain: IpcMain,
    options: ElectronRendererHeartbeatHandlerOptions
): void {
    ipcMain.on('renderer:heartbeat', (event) => {
        // 所有窗口共用同一份 preload，只有主窗口的心跳参与冻结判定：
        // 悬浮窗或应用窗口存活时不应掩盖主窗口自身的冻结。
        const mainWindow = options.getMainWindow();
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (event.sender.id !== mainWindow.webContents.id) return;
        options.onHeartbeat();
    });
}

/**
 * Linux 阴影窗口的内容边缘 resize：renderer 感应条（贴内容边缘）发起/结束拖动
 * 会话，鼠标由主进程轮询光标位置实时 setBounds，触摸屏/手写笔由 renderer 上报
 * 窗口内坐标驱动（详见 windows/shadow-resize.ts）。
 */
export function registerElectronShadowResizeHandlers(ipcMain: IpcMain): void {
    if (process.platform !== 'linux') {
        return;
    }
    // 触摸排障用：end 时输出本次会话收到的坐标更新条数，0 条说明 renderer 的
    // pointer 事件根本没到达（被原生 resize 边框拦截或手势被浏览器接管）
    let resizeMoveCount = 0;
    let resizeSessionDriver: ShadowResizeDriver | null = null;
    ipcMain.on('window:shadowResizeStart', (event, direction: unknown, options: unknown) => {
        const normalized = normalizeShadowResizeDirection(direction);
        if (normalized === null) {
            return;
        }
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win || win.isDestroyed()) {
            return;
        }
        const [minWidth, minHeight] = win.getMinimumSize();
        const o = options as { driver?: unknown; clientX?: unknown; clientY?: unknown } | null | undefined;
        const driver: ShadowResizeDriver = o?.driver === 'pointer' ? 'pointer' : 'cursor';
        // NaN/Infinity 会污染 bounds 换算，坐标必须是有限数值
        const startClient =
            typeof o?.clientX === 'number' &&
            Number.isFinite(o.clientX) &&
            typeof o.clientY === 'number' &&
            Number.isFinite(o.clientY)
                ? { x: o.clientX, y: o.clientY }
                : undefined;
        resizeMoveCount = 0;
        resizeSessionDriver = driver;
        if (driver === 'pointer') {
            // info 级：不启用 debug 模式也能确认触摸事件是否到达 renderer
            logger.info(
                `[shadow-resize] pointer start direction=${normalized} startClient=${JSON.stringify(startClient ?? null)}`
            );
        }
        startShadowResizeSession(win, normalized, minWidth, minHeight, driver, startClient);
    });
    ipcMain.on('window:shadowResizeMove', (_event, point: unknown) => {
        const p = point as { x?: unknown; y?: unknown } | null | undefined;
        const x = p?.x;
        const y = p?.y;
        if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
            return;
        }
        resizeMoveCount += 1;
        updateShadowResizeSession({ x, y });
    });
    ipcMain.on('window:shadowResizeEnd', () => {
        if (resizeSessionDriver === 'pointer') {
            logger.info(`[shadow-resize] pointer end moves=${resizeMoveCount}`);
        }
        resizeMoveCount = 0;
        resizeSessionDriver = null;
        endShadowResizeSession();
    });
    app.on('before-quit', () => {
        endShadowResizeSession();
    });
}

/**
 * 主窗口顶部拖拽层的手动拖动（Linux only）：renderer 通知开始/结束，鼠标由本进程
 * 轮询光标驱动整窗移动，触摸屏/手写笔由 renderer 上报窗口内坐标驱动。背景与
 * bounds 换算见 windows/window-drag.ts。
 */
export function registerElectronWindowDragHandlers(ipcMain: IpcMain): void {
    if (process.platform !== 'linux') {
        return;
    }
    ipcMain.on('window:dragStart', (event, grab: unknown) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win || win.isDestroyed()) {
            return;
        }
        const p = grab as { x?: unknown; y?: unknown; driver?: unknown } | null | undefined;
        const x = p?.x;
        const y = p?.y;
        const grabPoint =
            typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
                ? { x, y }
                : undefined;
        const driver: WindowDragDriver = p?.driver === 'pointer' ? 'pointer' : 'cursor';
        startWindowDragSession(win, grabPoint, driver);
    });
    ipcMain.on('window:dragMove', (_event, point: unknown) => {
        const p = point as { x?: unknown; y?: unknown } | null | undefined;
        const x = p?.x;
        const y = p?.y;
        if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
            return;
        }
        updateWindowDragSession({ x, y });
    });
    ipcMain.on('window:dragEnd', () => {
        endWindowDragSession();
    });
    app.on('before-quit', () => {
        endWindowDragSession();
    });
}

export interface ElectronWindowControlHandlerOptions {
    getWindowIcon: () => string | Electron.NativeImage | undefined;
    getRendererPreloadPath: () => string;
    computeEffectiveZoom: () => number;
    displayZoomSync: DisplayZoomSync<BrowserWindow>;
    installWebviewHostHandlers: (win: BrowserWindow) => void;
    rendererDir: string;
    applicationWindowContents?: WeakSet<Electron.WebContents>;
}

export function registerElectronWindowControlHandlers(
    ipcMain: IpcMain,
    options: ElectronWindowControlHandlerOptions
): void {
    // 通用窗口控制 IPC（通过 event.sender 定位当前窗口）
    ipcMain.handle('window:close', async (event) => {
        BrowserWindow.fromWebContents(event.sender)?.close();
    });
    ipcMain.handle('window:minimize', async (event) => {
        BrowserWindow.fromWebContents(event.sender)?.minimize();
    });
    ipcMain.handle('window:maximize', async (event) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (win) {
            if (win.isMaximized()) {
                win.unmaximize();
            } else {
                win.maximize();
            }
        }
    });
    ipcMain.handle('window:isMaximized', async (event) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        return { status: 'ok', data: win?.isMaximized() ?? false };
    });
    ipcMain.handle('app:quit', async () => {
        app.quit();
    });

    // 剪贴板：渲染器默认沙箱化，preload 无法使用 electron clipboard 模块，
    // 由主进程代执行（自绘编辑菜单的复制/粘贴、工作空间路径复制等）
    ipcMain.handle('clipboard:writeText', (_event, text: unknown) => {
        if (typeof text !== 'string') return;
        clipboard.writeText(text);
    });
    ipcMain.handle('clipboard:readText', () => {
        try {
            return clipboard.readText();
        } catch {
            return '';
        }
    });

    // 在新窗口中打开应用
    ipcMain.handle('application:openInNewWindow', async (_event, bundleName: string) => {
        try {
            // 浏览器应用依赖 webview（iframe 内不可用），只能内联挂载在主窗口；
            // 这里直接拒绝，避免开出一个只会白屏/报错的独立窗口
            if (bundleName === 'browser') {
                return { status: 'error', message: 'browser application does not support separate window' };
            }
            const appConfig = ApplicationRegistry.getApplicationGUIConfig(bundleName) as
                | Record<string, unknown>
                | undefined;
            const appName = (appConfig?.name as string) || bundleName;

            const appWindow = new BrowserWindow({
                width: 1100,
                height: 680,
                minWidth: 480,
                minHeight: 320,
                frame: false,
                icon: options.getWindowIcon(),
                title: appName,
                show: false,
                paintWhenInitiallyHidden: true,
                backgroundColor: '#1e1e1e', // 防止深色模式缩放窗口时露出原生白底
                webPreferences: {
                    nodeIntegration: false,
                    nodeIntegrationInSubFrames: true,
                    contextIsolation: true,
                    webviewTag: true,
                    allowRunningInsecureContent: true,
                    backgroundThrottling: true,
                    preload: options.getRendererPreloadPath(),
                    // zoom 按 webContents 独立存储，新窗口不会自动继承主窗口的缩放，
                    // 必须显式给出初始值（后续变更由 displayZoomSync 广播）
                    zoomFactor: options.computeEffectiveZoom()
                }
            });

            // 独立应用窗口也跟随缩放偏好：窗口内的 Ctrl+{+,-,0} 与主窗口一致
            options.applicationWindowContents?.add(appWindow.webContents);
            options.displayZoomSync.add(appWindow);
            appWindow.once('closed', () => options.displayZoomSync.remove(appWindow));

            options.installWebviewHostHandlers(appWindow);
            appWindow.setMenu(null);
            appWindow.once('ready-to-show', () => {
                appWindow.show();
                // 应用的延迟加载（如 AgentOffice 自定义 agent 磁盘扫描 + MCP 同步）
                // 不阻塞窗口显示，窗口展示后在后台补齐 AgentRegistry 注册；
                // 子应用 UI 依赖的 worker 数据本身不依赖该注册。
                void ApplicationRegistry.ensureApplicationLoaded(bundleName);
            });

            // 统一加载壳页面，由壳页面根据 app 类型决定 iframe 内容
            if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
                const baseUrl = process.env['ELECTRON_RENDERER_URL'];
                const appUrl = new URL('application_window.html', baseUrl);
                appUrl.searchParams.set('applicationBundleName', bundleName);
                await appWindow.loadURL(appUrl.toString());
            } else {
                await appWindow.loadFile(path.join(options.rendererDir, 'application_window.html'), {
                    query: { applicationBundleName: bundleName }
                });
            }

            return { status: 'ok' };
        } catch (error) {
            logger.error(`Failed to open app in new window: ${error}`);
            return { status: 'error', message: String(error) };
        }
    });
}
