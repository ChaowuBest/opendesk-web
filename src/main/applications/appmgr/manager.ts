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

import AdmZip from 'adm-zip';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { z } from 'zod';
import { getOpendeskDirectory } from '../../utils/setting.js';
import { logger } from '../../utils/logger.js';
import { copyTree } from '../../../utils/path.js';
import type { OpenDeskAppManifest } from '../base.js';
import { escapeHtmlInsideJsTemplate } from '../../../common/utils/escape.js';

const BUNDLE_NAME_MESSAGE =
    '包名只能包含小写字母、数字、点号和连字符，必须以小写字母开头，不能以点号或连字符结尾，也不能连续使用分隔符。';
const BundleNameSchema = z
    .string()
    .min(2, BUNDLE_NAME_MESSAGE)
    .max(128, BUNDLE_NAME_MESSAGE)
    .regex(/^[a-z][a-z0-9]*(?:[.-]?[a-z0-9]+)*$/, BUNDLE_NAME_MESSAGE);

export const AppManifestSchema = z.object({
    schemaVersion: z.literal(1),
    bundleName: BundleNameSchema,
    displayName: z.string().min(1),
    versionName: z.string().min(1),
    entry: z.string().min(1),
    icon: z.string().optional(),
    description: z.string().optional(),
    skills: z.array(z.string()).optional(),
    permissions: z.array(z.string()).optional()
});

export interface UserAppVersionRecord {
    versionId: string;
    versionName: string;
    parentVersionId: string | null;
    codePath: string;
    manifest: OpenDeskAppManifest;
    createdAt: string;
}

export interface UserAppRecord {
    bundleName: string;
    displayName: string;
    description?: string;
    iconPath?: string;
    active: boolean;
    currentVersionId: string;
    versions: UserAppVersionRecord[];
    createdAt: string;
    updatedAt: string;
}

export interface AppMgrState {
    schemaVersion: 1;
    apps: UserAppRecord[];
}

export interface InstallAppResult {
    app: UserAppRecord;
    version: UserAppVersionRecord;
}

const STATE_SCHEMA_VERSION = 1;

function normalizePathForUrl(filePath: string): string {
    return filePath.replace(/\\/g, '/');
}

export function getAppMgrDirectory(): string {
    return path.join(getOpendeskDirectory(), 'appmgr');
}

export function getManagedAppsDirectory(): string {
    return path.join(getAppMgrDirectory(), 'apps');
}

export function getAppMgrStateFilePath(): string {
    return path.join(getAppMgrDirectory(), 'apps.json');
}

export function createVersionId(): string {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 12);
}

export function validateBundleName(bundleName: string): void {
    const result = BundleNameSchema.safeParse(bundleName);
    if (!result.success) {
        throw new Error(BUNDLE_NAME_MESSAGE);
    }
}

function ensureDirectories(): void {
    fs.mkdirSync(getManagedAppsDirectory(), { recursive: true });
}

function readJsonFile<T>(filePath: string, fallback: T): T {
    if (!fs.existsSync(filePath)) {
        return fallback;
    }
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
    } catch (error) {
        logger.warn(`[appmgr] failed to read ${filePath}: ${error}`);
        return fallback;
    }
}

function writeJsonFile(filePath: string, data: unknown): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 4), 'utf-8');
    fs.renameSync(tmpPath, filePath);
}

function isSafeRelativePath(relPath: string): boolean {
    if (!relPath || path.isAbsolute(relPath) || /^[a-zA-Z]:[\\/]/.test(relPath)) {
        return false;
    }
    return !relPath.split(/[\\/]+/).includes('..');
}

function assertSafeRelativePath(relPath: string): void {
    if (!isSafeRelativePath(relPath)) {
        throw new Error(`Unsafe app package path: ${relPath}`);
    }
}

function assertPathInside(baseDir: string, targetPath: string): void {
    const base = path.resolve(baseDir);
    const target = path.resolve(targetPath);
    if (target !== base && !target.startsWith(`${base}${path.sep}`)) {
        throw new Error(`Unsafe extraction target: ${targetPath}`);
    }
}

function getEntryText(zip: AdmZip, entryName: string): string | null {
    const entry = zip.getEntry(entryName);
    if (!entry || entry.isDirectory) {
        return null;
    }
    return entry.getData().toString('utf-8');
}

function readManifestFromDirectory(sourceDir: string): OpenDeskAppManifest {
    const manifestPath = path.join(sourceDir, 'opendesk-app.json');
    if (!fs.existsSync(manifestPath)) {
        throw new Error('opendesk-app.json not found');
    }
    return AppManifestSchema.parse(JSON.parse(fs.readFileSync(manifestPath, 'utf-8')));
}

function readManifestFromZip(zip: AdmZip): OpenDeskAppManifest {
    const manifestText = getEntryText(zip, 'opendesk-app.json');
    if (!manifestText) {
        throw new Error('opendesk-app.json not found in app package');
    }
    return AppManifestSchema.parse(JSON.parse(manifestText));
}

export function readAppManifestFromZipFile(zipPath: string): OpenDeskAppManifest {
    if (!fs.existsSync(zipPath)) {
        throw new Error(`zip file not found: ${zipPath}`);
    }
    return readManifestFromZip(new AdmZip(zipPath));
}

function extractZipSafely(zip: AdmZip, targetDir: string): void {
    fs.mkdirSync(targetDir, { recursive: true });
    for (const entry of zip.getEntries()) {
        const entryName = entry.entryName.replace(/\\/g, '/');
        assertSafeRelativePath(entryName);
        const targetPath = path.join(targetDir, entryName);
        assertPathInside(targetDir, targetPath);
        if (entry.isDirectory) {
            fs.mkdirSync(targetPath, { recursive: true });
        } else {
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, entry.getData());
        }
    }
}

function copyDirectory(sourceDir: string, targetDir: string): Promise<void> {
    // 同步递归复制会把主进程冻住（2 万文件实测约 11.6s，期间窗口无响应、IPC 全停）。
    // copyTree 的选型与跨平台注意事项见其注释。
    //
    // ⚠ 必须 dereference: true。copyTree 默认「重建链接」，而 Windows 上非管理员/非
    // 开发者模式无权创建符号链接，源目录里只要有一个目录链接（pnpm 风格的
    // node_modules、用户自建的软链）整个安装就会抛 EPERM 失败。实测这里与 skillmgr
    // 的 copyDirRecursive 情况不同：旧实现的写法是 `isDirectory / else if isFile`，
    // 链接两者都不是，会被**静默跳过**（装出的应用因此缺文件）；改成实体化是修正该缺陷。
    //
    // 能力的边界：实体化意味着链接目标的内容会被复制进来，源目录里若存在指向自身之外
    // 的链接（打包产物、恶意应用包），外部内容会被一并装进应用目录。这是从「静默跳过」
    // 换来的必要代价——否则链接型依赖无法安装。悬空链接则会让安装显式失败（ENOENT），
    // 而旧实现是静默跳过；这里选择报错，因为装出一个缺文件的应用更难排查。
    return copyTree(sourceDir, targetDir, { force: true, dereference: true });
}

function removeDirectoryIfExists(dirPath: string): void {
    if (fs.existsSync(dirPath)) {
        fs.rmSync(dirPath, { recursive: true, force: true });
    }
}

function removeDirectoryIfEmpty(dirPath: string): void {
    if (fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory() && fs.readdirSync(dirPath).length === 0) {
        fs.rmdirSync(dirPath);
    }
}

function copyIconFromVersion(appDir: string, versionDir: string, manifest: OpenDeskAppManifest): string | undefined {
    if (!manifest.icon) {
        // 没有指定图标时，不生成空白占位图。由协议 handler 回退到 default_icon.png
        return undefined;
    }
    assertSafeRelativePath(manifest.icon);
    const sourceIconPath = path.join(versionDir, manifest.icon);
    assertPathInside(versionDir, sourceIconPath);
    if (!fs.existsSync(sourceIconPath)) {
        throw new Error(`icon file not found: ${manifest.icon}`);
    }
    const targetIconPath = path.join(appDir, 'icon.png');
    fs.mkdirSync(appDir, { recursive: true });
    fs.copyFileSync(sourceIconPath, targetIconPath);
    return targetIconPath;
}

export function appIconUrl(bundleName: string): string {
    return `opendesk-app://${bundleName}/icon.svg`;
}

export function appEntryUrl(app: UserAppRecord, versionId: string = app.currentVersionId): string {
    const version = app.versions.find((item) => item.versionId === versionId);
    if (!version) {
        throw new Error(`version ${versionId} not found for ${app.bundleName}`);
    }
    return `opendesk-app://${app.bundleName}/${version.versionId}/${version.manifest.entry}?applicationBundleName=${encodeURIComponent(app.bundleName)}`;
}

export function toPublicUserApp(app: UserAppRecord): Record<string, unknown> {
    return {
        bundleName: app.bundleName,
        name: app.displayName,
        displayName: app.displayName,
        description: app.description || '',
        showIcon: app.active,
        isExperimental: false,
        iconUrl: appIconUrl(app.bundleName),
        entryUrl: appEntryUrl(app),
        source: 'user',
        removable: true,
        active: app.active,
        currentVersionId: app.currentVersionId,
        versions: app.versions.map((version) => ({
            versionId: version.versionId,
            versionName: version.versionName,
            parentVersionId: version.parentVersionId,
            codePath: normalizePathForUrl(version.codePath),
            createdAt: version.createdAt
        }))
    };
}

export class AppManagerStore {
    static loadState(): AppMgrState {
        ensureDirectories();
        const state = readJsonFile<AppMgrState>(getAppMgrStateFilePath(), {
            schemaVersion: STATE_SCHEMA_VERSION,
            apps: []
        });
        if (state.schemaVersion !== STATE_SCHEMA_VERSION || !Array.isArray(state.apps)) {
            return { schemaVersion: STATE_SCHEMA_VERSION, apps: [] };
        }
        return state;
    }

    static saveState(state: AppMgrState): void {
        writeJsonFile(getAppMgrStateFilePath(), state);
    }

    static listApps(): UserAppRecord[] {
        return this.loadState().apps;
    }

    static listActiveApps(): UserAppRecord[] {
        return this.listApps().filter((app) => app.active);
    }

    static getApp(bundleName: string): UserAppRecord | undefined {
        return this.listApps().find((app) => app.bundleName === bundleName);
    }

    static getAppOrThrow(bundleName: string): UserAppRecord {
        const app = this.getApp(bundleName);
        if (!app) {
            throw new Error(`application ${bundleName} not found`);
        }
        return app;
    }

    static installFromZip(zipPath: string): InstallAppResult {
        ensureDirectories();
        if (!fs.existsSync(zipPath)) {
            throw new Error(`zip file not found: ${zipPath}`);
        }
        const zip = new AdmZip(zipPath);
        const manifest = readManifestFromZip(zip);
        assertSafeRelativePath(manifest.entry);
        if (manifest.icon) assertSafeRelativePath(manifest.icon);

        const state = this.loadState();
        const existing = state.apps.find((app) => app.bundleName === manifest.bundleName);
        const appDir = path.join(getManagedAppsDirectory(), manifest.bundleName);
        const versionId = createVersionId();
        const tmpDir = path.join(appDir, `.install-${versionId}`);
        const versionDir = path.join(appDir, versionId);
        removeDirectoryIfExists(tmpDir);
        removeDirectoryIfExists(versionDir);

        try {
            extractZipSafely(zip, tmpDir);
            const entryPath = path.join(tmpDir, manifest.entry);
            assertPathInside(tmpDir, entryPath);
            if (!fs.existsSync(entryPath)) {
                throw new Error(`entry file not found: ${manifest.entry}`);
            }
            fs.renameSync(tmpDir, versionDir);
            const iconPath = copyIconFromVersion(appDir, versionDir, manifest);
            const now = new Date().toISOString();
            const version: UserAppVersionRecord = {
                versionId,
                versionName: manifest.versionName,
                parentVersionId: existing?.currentVersionId ?? null,
                codePath: versionDir,
                manifest,
                createdAt: now
            };

            let app: UserAppRecord;
            if (existing) {
                existing.displayName = manifest.displayName;
                existing.description = manifest.description || existing.description;
                existing.iconPath = iconPath;
                existing.active = true;
                existing.currentVersionId = versionId;
                existing.versions.push(version);
                existing.updatedAt = now;
                app = existing;
            } else {
                app = {
                    bundleName: manifest.bundleName,
                    displayName: manifest.displayName,
                    description: manifest.description,
                    iconPath,
                    active: true,
                    currentVersionId: versionId,
                    versions: [version],
                    createdAt: now,
                    updatedAt: now
                };
                state.apps.push(app);
            }
            this.saveState(state);
            return { app, version };
        } catch (error) {
            removeDirectoryIfExists(tmpDir);
            removeDirectoryIfExists(versionDir);
            if (!existing) {
                removeDirectoryIfEmpty(appDir);
            }
            throw error;
        }
    }

    static async installFromDirectory(sourceDir: string): Promise<InstallAppResult> {
        ensureDirectories();
        const manifest = readManifestFromDirectory(sourceDir);
        assertSafeRelativePath(manifest.entry);
        if (manifest.icon) assertSafeRelativePath(manifest.icon);

        const appDir = path.join(getManagedAppsDirectory(), manifest.bundleName);
        const versionId = createVersionId();
        const tmpDir = path.join(appDir, `.install-${versionId}`);
        const versionDir = path.join(appDir, versionId);
        removeDirectoryIfExists(tmpDir);
        removeDirectoryIfExists(versionDir);

        try {
            await copyDirectory(sourceDir, tmpDir);
            // 复制期间会让出事件循环，状态必须在这之后重新读取：否则会用复制开始前的
            // 快照 saveState，覆盖掉窗口内其他写入（并发安装、setActive 等）。
            const state = this.loadState();
            const existing = state.apps.find((app) => app.bundleName === manifest.bundleName);
            const entryPath = path.join(tmpDir, manifest.entry);
            assertPathInside(tmpDir, entryPath);
            if (!fs.existsSync(entryPath)) {
                throw new Error(`entry file not found: ${manifest.entry}`);
            }
            fs.renameSync(tmpDir, versionDir);
            const iconPath = copyIconFromVersion(appDir, versionDir, manifest);
            const now = new Date().toISOString();
            const version: UserAppVersionRecord = {
                versionId,
                versionName: manifest.versionName,
                parentVersionId: existing?.currentVersionId ?? null,
                codePath: versionDir,
                manifest,
                createdAt: now
            };

            let app: UserAppRecord;
            if (existing) {
                existing.displayName = manifest.displayName;
                existing.description = manifest.description || existing.description;
                existing.iconPath = iconPath;
                existing.active = true;
                existing.currentVersionId = versionId;
                existing.versions.push(version);
                existing.updatedAt = now;
                app = existing;
            } else {
                app = {
                    bundleName: manifest.bundleName,
                    displayName: manifest.displayName,
                    description: manifest.description,
                    iconPath,
                    active: true,
                    currentVersionId: versionId,
                    versions: [version],
                    createdAt: now,
                    updatedAt: now
                };
                state.apps.push(app);
            }
            this.saveState(state);
            return { app, version };
        } catch (error) {
            // 失败路径同样异步删除：复制到一半的目录可能很大，同步 rm 会冻住主进程。
            // 清理失败不能让 catch 抛出别的异常——那会掩盖真正的失败原因（例如入口文件
            // 缺失被替换成一个 EPERM），残留目录下次安装时会先被 removeDirectoryIfExists 清掉。
            try {
                await fs.promises.rm(tmpDir, { recursive: true, force: true });
                await fs.promises.rm(versionDir, { recursive: true, force: true });
            } catch (cleanupError) {
                logger.warn(`[appmgr] 清理安装残留失败（忽略）: ${manifest.bundleName} ${cleanupError}`);
            }
            // 用重新读取的状态判断是否需要收敛空目录：复制窗口内可能有别的安装
            // 刚创建了同一个 appDir，此时不能把它删掉。
            if (!this.getApp(manifest.bundleName)) {
                removeDirectoryIfEmpty(appDir);
            }
            throw error;
        }
    }

    static async createApp(input: {
        bundleName: string;
        displayName: string;
        description?: string;
    }): Promise<InstallAppResult> {
        validateBundleName(input.bundleName);
        if (this.getApp(input.bundleName)) {
            throw new Error(`application ${input.bundleName} already exists`);
        }
        const sourceDir = path.join(getAppMgrDirectory(), '.templates', `${input.bundleName}-${Date.now()}`);
        removeDirectoryIfExists(sourceDir);
        fs.mkdirSync(path.join(sourceDir, 'renderer'), { recursive: true });
        // 生成一个最小的 1x1 蓝色 PNG 作为默认图标
        // PNG 签名 + IHDR + IDAT + IEND
        const defaultIcon = Buffer.from([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
            0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00,
            0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0x60, 0xf8, 0x0f, 0x00, 0x00, 0x01, 0x00, 0x01, 0x3c, 0xf8,
            0x05, 0x8a, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
        ]);
        fs.writeFileSync(path.join(sourceDir, 'icon.png'), defaultIcon);
        const manifest: OpenDeskAppManifest = {
            schemaVersion: 1,
            bundleName: input.bundleName,
            displayName: input.displayName,
            versionName: '初始版本',
            entry: 'renderer/index.html',
            icon: 'icon.png',
            description: input.description || '由应用管理创建的 OpenDesk 应用模板'
        };
        fs.writeFileSync(path.join(sourceDir, 'opendesk-app.json'), JSON.stringify(manifest, null, 4), 'utf-8');
        fs.writeFileSync(
            path.join(sourceDir, 'renderer', 'index.html'),
            [
                '<!doctype html>',
                '<html lang="zh-CN">',
                '<head>',
                '    <meta charset="UTF-8">',
                '    <meta name="viewport" content="width=device-width, initial-scale=1.0">',
                `    <title>${escapeHtmlInsideJsTemplate(input.displayName)}</title>`,
                '    <script type="module" src="./main.js"></script>',
                '</head>',
                '<body>',
                '    <open-desk-sample-app></open-desk-sample-app>',
                '</body>',
                '</html>'
            ].join('\n'),
            'utf-8'
        );
        fs.writeFileSync(
            path.join(sourceDir, 'renderer', 'main.js'),
            [
                'class OpenDeskSampleApp extends HTMLElement {',
                '    connectedCallback() {',
                '        this.innerHTML = `',
                '            <style>',
                '                :host { display: flex; height: 100vh; box-sizing: border-box; padding: 32px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8fafc; color: #111827; }',
                '                main { width: 100%; border: 1px solid #e5e7eb; border-radius: 12px; background: #fff; padding: 28px; box-shadow: 0 8px 30px rgba(15, 23, 42, 0.06); }',
                '                h1 { margin: 0 0 10px; font-size: 24px; }',
                '                p { margin: 0; color: #6b7280; line-height: 1.6; }',
                '            </style>',
                '            <main>',
                `                <h1>${escapeHtmlInsideJsTemplate(input.displayName)}</h1>`,
                '                <p>这是一个最小 OpenDesk 应用模板。你可以从这里开始构建自己的界面。</p>',
                '            </main>',
                '        `;',
                '    }',
                '}',
                'customElements.define("open-desk-sample-app", OpenDeskSampleApp);'
            ].join('\n'),
            'utf-8'
        );

        try {
            return await this.installFromDirectory(sourceDir);
        } finally {
            // 必须等复制落盘再删模板目录：installFromDirectory 是异步的，同步删会把
            // 正在读取的源目录抽走（表现为 ENOENT lstat 到 .templates 下的中间目录）。
            //
            // 删除失败不能让 finally 抛出去：那会覆盖 installFromDirectory 的原始错误，
            // 用户看到的是一个与本因无关的 ENOENT/EPERM。模板目录删不掉只是留点垃圾，
            // 下次同名安装会先 removeDirectoryIfExists 清掉，因此这里只记日志。
            try {
                await fs.promises.rm(sourceDir, { recursive: true, force: true });
            } catch (error) {
                logger.warn(`[appmgr] 清理应用模板目录失败（忽略）: ${sourceDir} ${error}`);
            }
        }
    }

    static setActive(bundleName: string, active: boolean): UserAppRecord {
        const state = this.loadState();
        const app = state.apps.find((item) => item.bundleName === bundleName);
        if (!app) {
            throw new Error(`application ${bundleName} not found`);
        }
        app.active = active;
        app.updatedAt = new Date().toISOString();
        this.saveState(state);
        return app;
    }

    static setCurrentVersion(bundleName: string, versionId: string): UserAppRecord {
        const state = this.loadState();
        const app = state.apps.find((item) => item.bundleName === bundleName);
        if (!app) {
            throw new Error(`application ${bundleName} not found`);
        }
        if (!app.versions.some((version) => version.versionId === versionId)) {
            throw new Error(`version ${versionId} not found for ${bundleName}`);
        }
        app.currentVersionId = versionId;
        app.updatedAt = new Date().toISOString();
        this.saveState(state);
        return app;
    }

    static updateMetadata(input: {
        bundleName: string;
        displayName?: string;
        description?: string;
        iconSourcePath?: string;
        iconDataUrl?: string;
    }): UserAppRecord {
        const state = this.loadState();
        const app = state.apps.find((item) => item.bundleName === input.bundleName);
        if (!app) {
            throw new Error(`application ${input.bundleName} not found`);
        }
        if (input.displayName !== undefined) {
            app.displayName = input.displayName;
        }
        if (input.description !== undefined) {
            app.description = input.description;
        }
        if (input.iconSourcePath) {
            const appDir = path.join(getManagedAppsDirectory(), app.bundleName);
            const iconPath = path.join(appDir, 'icon.png');
            fs.mkdirSync(appDir, { recursive: true });
            fs.copyFileSync(input.iconSourcePath, iconPath);
            app.iconPath = iconPath;
        } else if (input.iconDataUrl) {
            // base64 data URL: "data:image/png;base64,iVBORw0KG..."
            const base64Data = input.iconDataUrl.replace(/^data:image\/\w+;base64,/, '');
            const appDir = path.join(getManagedAppsDirectory(), app.bundleName);
            const iconPath = path.join(appDir, 'icon.png');
            fs.mkdirSync(appDir, { recursive: true });
            fs.writeFileSync(iconPath, Buffer.from(base64Data, 'base64'));
            app.iconPath = iconPath;
        }
        app.updatedAt = new Date().toISOString();
        this.saveState(state);
        return app;
    }

    static async createNewVersion(
        bundleName: string,
        options: { versionName?: string; displayName?: string; description?: string } = {}
    ): Promise<InstallAppResult> {
        ensureDirectories();
        // 复制前先确认应用与当前版本存在（拿到复制源）；复制会让出事件循环，
        // 落盘前必须重新读取状态，否则会用旧快照覆盖窗口内的其他写入。
        const snapshot = this.loadState();
        const snapshotApp = snapshot.apps.find((item) => item.bundleName === bundleName);
        if (!snapshotApp) {
            throw new Error(`application ${bundleName} not found`);
        }
        const currentVersion = snapshotApp.versions.find((v) => v.versionId === snapshotApp.currentVersionId);
        if (!currentVersion) {
            throw new Error(`current version ${snapshotApp.currentVersionId} not found for ${bundleName}`);
        }

        const versionId = createVersionId();
        const versionDir = path.join(getManagedAppsDirectory(), bundleName, versionId);
        const versionName = options.versionName || `AI 修改 (${versionId})`;

        // 复制当前版本代码到新版本目录
        await copyDirectory(currentVersion.codePath, versionDir);

        try {
            const state = this.loadState();
            const app = state.apps.find((item) => item.bundleName === bundleName);
            if (!app) {
                throw new Error(`application ${bundleName} not found`);
            }
            const manifest = { ...currentVersion.manifest };
            if (options.displayName) manifest.displayName = options.displayName;
            if (options.description) manifest.description = options.description;

            const now = new Date().toISOString();
            const version: UserAppVersionRecord = {
                versionId,
                versionName,
                parentVersionId: app.currentVersionId,
                codePath: versionDir,
                manifest,
                createdAt: now
            };

            app.currentVersionId = versionId;
            app.versions.push(version);
            app.updatedAt = now;
            if (options.displayName) app.displayName = options.displayName;
            if (options.description) app.description = options.description;

            this.saveState(state);
            return { app, version };
        } catch (error) {
            // 落盘失败时清掉刚复制出来的版本目录，避免留下无法被状态引用的孤儿版本。
            // 清理本身失败时只记日志，不能覆盖真正的失败原因。
            try {
                await fs.promises.rm(versionDir, { recursive: true, force: true });
            } catch (cleanupError) {
                logger.warn(`[appmgr] 清理新版本目录失败（忽略）: ${versionDir} ${cleanupError}`);
            }
            throw error;
        }
    }

    static deleteApp(bundleName: string): { success: true } {
        const state = this.loadState();
        const before = state.apps.length;
        state.apps = state.apps.filter((app) => app.bundleName !== bundleName);
        if (state.apps.length === before) {
            throw new Error(`application ${bundleName} not found`);
        }
        this.saveState(state);
        removeDirectoryIfExists(path.join(getManagedAppsDirectory(), bundleName));
        return { success: true };
    }
}
