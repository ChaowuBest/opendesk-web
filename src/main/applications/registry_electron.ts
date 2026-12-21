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

/**
 * 用于实现ApplicationRegistry中部分与Electron强绑定的功能
 * 其他标准功能（可以在CLI版本中复用的仍然在registry.ts中实现）
 */

import { openDeskOfficeMediaSchemes } from '@bitclub.ai/opendesk-office/host-security';
import { ApplicationRegistry } from './registry.js';
import { t } from '../../locale/index.js';
import { app, protocol, session } from 'electron';
import fs from 'fs';
import path from 'path';
import { AppManagerStore } from './appmgr/manager.js';
import { INSPIRATION_PREVIEW_PARTITION } from './inspiration/common.js';
import { INSPIRATION_PREVIEW_SCHEME, inspirationPreviewHandler } from './inspiration/preview-protocol.js';

const EXTERNAL_APP_SCHEME = 'opendesk-app';

function mimeTypeFor(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    switch (ext) {
        case '.html':
            return 'text/html; charset=utf-8';
        case '.js':
            return 'text/javascript; charset=utf-8';
        case '.css':
            return 'text/css; charset=utf-8';
        case '.json':
            return 'application/json; charset=utf-8';
        case '.png':
            return 'image/png';
        case '.jpg':
        case '.jpeg':
            return 'image/jpeg';
        case '.svg':
            return 'image/svg+xml';
        case '.webp':
            return 'image/webp';
        case '.ico':
            return 'image/x-icon';
        default:
            return 'application/octet-stream';
    }
}

function assertPathInside(baseDir: string, targetPath: string): void {
    const base = path.resolve(baseDir);
    const target = path.resolve(targetPath);
    if (target !== base && !target.startsWith(`${base}${path.sep}`)) {
        throw new Error(`Unsafe app resource path: ${targetPath}`);
    }
}

function responseFromFile(filePath: string): Response {
    const body = fs.readFileSync(filePath);
    return new Response(body, {
        headers: {
            'content-type': mimeTypeFor(filePath),
            'cache-control': 'no-store'
        }
    });
}

function resourceNotFoundResponse(): Response {
    const message = t('app.resourceNotFound');
    return new Response(message.trim() ? message : 'Resource not found', { status: 404 });
}

function externalAppResourceHandler(request: Electron.ProtocolRequest): Response {
    const url = new URL(request.url);
    const bundleName = url.hostname;
    const appRecord = AppManagerStore.getApp(bundleName);
    if (!appRecord) {
        return new Response('Application not found', { status: 404 });
    }

    const parts = url.pathname
        .split('/')
        .filter(Boolean)
        .map((part) => decodeURIComponent(part));
    if (parts.length === 1 && (parts[0] === 'icon.png' || parts[0] === 'icon.svg')) {
        const iconPath = appRecord.iconPath;
        if (iconPath && fs.existsSync(iconPath)) {
            return responseFromFile(iconPath);
        }
        // 回退到用户放置的默认图标（生产/开发环境多路径查找）
        const defaultIconCandidates = [
            path.join(__dirname, '..', '..', 'renderer', 'applications', 'default_icon.png'),
            path.join(__dirname, '..', '..', 'renderer', 'applications', 'default_icon.svg'),
            path.join(app.getAppPath(), 'resources', 'renderer', 'applications', 'default_icon.png'),
            path.join(app.getAppPath(), 'resources', 'renderer', 'applications', 'default_icon.svg')
        ];
        for (const candidate of defaultIconCandidates) {
            if (fs.existsSync(candidate)) {
                return responseFromFile(candidate);
            }
        }
        return new Response('Icon not found', { status: 404 });
    }

    const [versionId, ...resourceParts] = parts;
    const version = appRecord.versions.find((item) => item.versionId === versionId);
    if (!version || resourceParts.length === 0) {
        return resourceNotFoundResponse();
    }

    const relPath = resourceParts.join('/');
    if (path.isAbsolute(relPath) || relPath.split(/[\\/]+/).includes('..')) {
        return new Response('Unsafe resource path', { status: 400 });
    }
    const filePath = path.join(version.codePath, relPath);
    assertPathInside(version.codePath, filePath);
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        return resourceNotFoundResponse();
    }
    return responseFromFile(filePath);
}

export function initializeRegistryProtocols() {
    // 收集协议配置并注册 schemes（必须在 app.whenReady() 之前）
    const protocolConfigs = ApplicationRegistry.collectProtocolHandlerEntries();
    const schemes = protocolConfigs.map((config) => ({
        scheme: config.scheme,
        privileges: config.privileges || { standard: true, secure: true, supportFetchAPI: true }
    }));
    schemes.push({
        scheme: EXTERNAL_APP_SCHEME,
        privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
    });
    // 灵感案例运行态预览协议：webview 加载案例目录下的多文件产物（游戏 HTML 等）
    schemes.push({
        scheme: INSPIRATION_PREVIEW_SCHEME,
        privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
    });

    protocol.registerSchemesAsPrivileged([...schemes, ...openDeskOfficeMediaSchemes]);

    // 主窗口在 app.whenReady() 后立即导航。默认 session 必须先注册图片协议，
    // 等到 initializeProtocolHandlers 再注册会导致首屏图片报 ERR_UNKNOWN_URL_SCHEME。
    app.once('ready', () => {
        protocol.handle(INSPIRATION_PREVIEW_SCHEME, inspirationPreviewHandler);
    });
}

/**
 * 注册协议 handlers
 * 在 app.whenReady() 之后调用
 */
export function initializeProtocolHandlers() {
    // 由各应用通过 base.getProtocolHandlers 注册自定义协议；主进程在此统一注册 handler
    const protocolConfigs = ApplicationRegistry.collectProtocolHandlerEntries();
    for (const { scheme, handler } of protocolConfigs) {
        // protocol.handle 期望的 handler 类型与我们的类型定义兼容，使用类型断言
        protocol.handle(scheme, handler as any);
    }
    protocol.handle(EXTERNAL_APP_SCHEME, externalAppResourceHandler as any);
    // 全局 protocol.handle 只作用于默认 session；预览 webview 使用独立 partition（独立 session），
    // 必须在同一 partition 的 session 上注册，否则 scheme 会被当作外部协议抛给操作系统
    // （系统弹“选择打开方式”对话框），预览无法加载案例资源
    const previewSession = session.fromPartition(INSPIRATION_PREVIEW_PARTITION);
    previewSession.protocol.handle(INSPIRATION_PREVIEW_SCHEME, inspirationPreviewHandler as any);
    // games 类目的灵感案例（如 wildclaw）会调用 requestPointerLock；OHOS PC Electron 适配层在
    // pointer lock 权限默认批准后（PointerLockController::LockPointer → WebContentsImpl::Focus）
    // 会形成高频重入风暴，主进程主线程被 100% CPU 占满，整个应用 UI 冻结。
    // 显式注册 handler 并拒绝 pointerLock 可绕过该 native 路径：案例侧 requestPointerLock 的
    // Promise 会 reject（游戏代码自行 catch），以“未锁定鼠标”模式继续运行。白名单与
    // embedBrowserUse 的 browserSession 保持一致。
    // 该重入风暴是 OHOS PC 适配层特有问题，其他平台走标准 Chromium 路径不受影响：不注册
    // permission handler 时 Electron 默认全部放行，游戏可正常锁定鼠标（视角控制不退化）。
    if ((process.platform as string) === 'openharmony') {
        previewSession.setPermissionRequestHandler((_webContents, permission, callback) => {
            const allowed = ['clipboard-read', 'clipboard-sanitized-write', 'media', 'geolocation', 'notifications'];
            callback(allowed.includes(permission));
        });
    }
}
