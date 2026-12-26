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

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isNewerVersion, isValidVersion } from '../utils/version.js';
import { parseJsonChunkedAsync } from '../utils/json-chunked-parse.js';
import type { ReadyUpdateRecord, UpdateRelease, UpdateServiceResponse, UpdateState } from './types.js';

export interface UpdateCoordinatorDependencies {
    currentVersion: string;
    stateDirectory: string;
    fetchRelease: () => Promise<UpdateRelease>;
    download: (
        release: UpdateRelease,
        destination: string,
        onProgress: (receivedBytes: number, totalBytes?: number) => void
    ) => Promise<void>;
    verify: (release: UpdateRelease, installerPath: string) => Promise<string>;
    submitToService: (record: ReadyUpdateRecord) => Promise<UpdateServiceResponse>;
    getActiveTasks: () => string[];
    stopActiveTasks: (taskIds: string[]) => Promise<void>;
    flushState: () => Promise<void>;
    prepareWindowsForQuit: () => Promise<boolean>;
    relaunch: () => void;
    quit: () => void;
    // 手动安装模式：下载校验完成后停在 ready，安装由 applyManualUpdate 触发
    // （macOS 本地替换 .app bundle；Windows 经系统更新服务）
    manualInstall?: boolean;
    // 安装包扩展名校验：Windows 为 .exe（默认），macOS 为 .dmg
    installerExtension?: string;
    // 手动安装模式的本地安装实现（macOS：挂载 DMG 替换 .app bundle），成功即视为 installed；
    // 未提供时（Windows）applyManualUpdate 转为把就绪包提交系统更新服务
    installManually?: (record: ReadyUpdateRecord) => Promise<void>;
    // 自动下载开关（读取用户设置）：返回 false 时检测到新版本只进入 available 提示，
    // 安装包由用户通过 downloadUpdate 显式拉取；未提供视为开启
    autoDownload?: () => boolean;
    onStateChanged?: (state: UpdateState) => void;
}

export class UpdateCoordinator {
    private state: UpdateState = { status: 'idle' };
    private operation?: Promise<UpdateState>;
    private pendingRecord?: ReadyUpdateRecord;
    private installedRecord?: Pick<ReadyUpdateRecord, 'version' | 'notes'>;
    readonly dependenciesForTesting: UpdateCoordinatorDependencies;

    constructor(private readonly dependencies: UpdateCoordinatorDependencies) {
        this.dependenciesForTesting = dependencies;
    }

    getState(): UpdateState {
        if (this.state.status !== 'ready' && this.state.status !== 'installed') return { ...this.state };
        return { ...this.state, activeTaskCount: this.dependencies.getActiveTasks().length };
    }

    private setState(state: UpdateState): UpdateState {
        this.state = state;
        const publicState = this.getState();
        this.dependencies.onStateChanged?.(publicState);
        return publicState;
    }

    private get readyRecordPath(): string {
        return path.join(this.dependencies.stateDirectory, 'ready.json');
    }

    private get expectedInstallerExtension(): string {
        return (this.dependencies.installerExtension ?? '.exe').toLowerCase();
    }

    async restore(): Promise<UpdateState> {
        try {
            const raw = (await parseJsonChunkedAsync(
                await fs.promises.readFile(this.readyRecordPath, 'utf8')
            )) as ReadyUpdateRecord;
            if (
                typeof raw.requestId !== 'string' ||
                !/^[0-9a-f-]{36}$/i.test(raw.requestId) ||
                typeof raw.version !== 'string' ||
                // 版本号必须是合法 SemVer：isNewerVersion 对解析不了的版本会退化成字符串不等于，
                // 记录里写坏的版本号就会绕过下面「必须比本地新」这道闸门
                !isValidVersion(raw.version) ||
                typeof raw.installerPath !== 'string' ||
                typeof raw.sha256 !== 'string' ||
                !/^[0-9a-f]{64}$/i.test(raw.sha256) ||
                // 远端发布版本必须比本地更新（本地可能是预发布/开发构建，按 SemVer 优先级比较）
                !isNewerVersion(raw.version, this.dependencies.currentVersion) ||
                path.dirname(path.resolve(raw.installerPath)) !== path.resolve(this.dependencies.stateDirectory) ||
                !raw.installerPath.toLowerCase().endsWith(this.expectedInstallerExtension) ||
                !fs.existsSync(raw.installerPath)
            ) {
                await this.discardRecord(raw);
                return this.setState({ status: 'idle' });
            }
            this.pendingRecord = raw;
            return this.setState({ ...raw, status: 'ready', activeTaskCount: 0 });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                await fs.promises.rm(this.readyRecordPath, { force: true });
            }
            return this.setState({ status: 'idle' });
        }
    }

    async checkForUpdates(download = false): Promise<UpdateState> {
        if (
            this.state.status === 'installed' ||
            this.state.status === 'restarting' ||
            this.state.status === 'installing'
        ) {
            return this.getState();
        }
        if (this.operation) return this.operation;
        if (this.pendingRecord) {
            if (this.dependencies.manualInstall) {
                // 待安装包仍在缓存里：恢复 ready 等用户再次触发安装（安装失败后的重试不重新下载）
                return this.setState({ ...this.pendingRecord, status: 'ready', activeTaskCount: 0 });
            }
            this.operation = this.submitRecord(this.pendingRecord).finally(() => {
                this.operation = undefined;
            });
            return this.operation;
        }
        this.operation = this.performCheck(download).finally(() => {
            this.operation = undefined;
        });
        return this.operation;
    }

    // available 态下用户显式请求下载：等价于一次强制下载的检查（不受 autoDownload 设置影响）
    async downloadUpdate(): Promise<UpdateState> {
        return this.checkForUpdates(true);
    }

    private async performCheck(download: boolean): Promise<UpdateState> {
        this.setState({ status: 'checking' });
        try {
            const release = await this.dependencies.fetchRelease();
            if (!isNewerVersion(release.version, this.dependencies.currentVersion)) {
                return this.setState({ status: 'upToDate', checkedAt: new Date().toISOString() });
            }
            const safeName = path.basename(release.installerName);
            if (
                safeName !== release.installerName ||
                !safeName.toLowerCase().endsWith(this.expectedInstallerExtension)
            ) {
                throw new Error('Release contains an invalid installer filename');
            }
            if (!download && this.dependencies.autoDownload?.() === false) {
                // 用户关闭了自动下载：只记录「有新版本」，安装包不落盘
                return this.setState({ status: 'available', version: release.version, notes: release.notes });
            }
            await fs.promises.mkdir(this.dependencies.stateDirectory, { recursive: true });
            const installerPath = path.join(this.dependencies.stateDirectory, safeName);
            this.setState({
                status: 'downloading',
                version: release.version,
                receivedBytes: 0,
                totalBytes: release.size
            });
            await this.dependencies.download(release, installerPath, (receivedBytes, totalBytes) => {
                this.setState({ status: 'downloading', version: release.version, receivedBytes, totalBytes });
            });
            const sha256 = await this.dependencies.verify(release, installerPath);
            const record: ReadyUpdateRecord = {
                requestId: crypto.randomUUID(),
                version: release.version,
                installerPath,
                sha256,
                notes: release.notes
            };
            await fs.promises.writeFile(`${this.readyRecordPath}.tmp`, JSON.stringify(record, null, 4), 'utf8');
            await fs.promises.rm(this.readyRecordPath, { force: true });
            await fs.promises.rename(`${this.readyRecordPath}.tmp`, this.readyRecordPath);
            this.pendingRecord = record;
            const readyState = this.setState({ ...record, status: 'ready', activeTaskCount: 0 });
            // 手动安装模式：包就绪即停在 ready，等用户触发 applyManualUpdate 安装
            if (this.dependencies.manualInstall) return readyState;
            return await this.submitRecord(record);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return this.setState({ status: 'error', code: 'update_check_failed', message });
        }
    }

    async submitPendingUpdate(): Promise<boolean> {
        // 手动安装模式下安装由 applyManualUpdate 完成，不经系统服务
        if (this.dependencies.manualInstall) return false;
        if (!this.pendingRecord || this.state.status !== 'ready') return false;
        if (this.operation) {
            await this.operation;
            return (this.state as UpdateState).status === 'installed';
        }
        this.operation = this.submitRecord(this.pendingRecord).finally(() => {
            this.operation = undefined;
        });
        await this.operation;
        return (this.state as UpdateState).status === 'installed';
    }

    // 手动安装模式：ready 后由用户触发的安装，
    // macOS 走本地替换（installManually 挂载 DMG 替换 .app bundle），
    // Windows 无本地实现，转为把就绪包提交系统更新服务，成功后进入 installed，
    // 再由 restartToApplyUpdate 重启
    async applyManualUpdate(): Promise<boolean> {
        if (!this.dependencies.manualInstall) return false;
        const record = this.pendingRecord;
        if (!record || this.state.status !== 'ready') return false;
        const operation = this.dependencies.installManually
            ? this.performManualInstall(record)
            : this.submitRecord(record);
        this.operation = operation.finally(() => {
            this.operation = undefined;
        });
        const state = await operation;
        return state.status === 'installed';
    }

    private async performManualInstall(record: ReadyUpdateRecord): Promise<UpdateState> {
        this.setState({ status: 'installing', version: record.version });
        try {
            await this.dependencies.installManually!(record);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            // 安装包与 ready 记录保留，用户可重试（checkForUpdates 会恢复 ready）
            return this.setState({ status: 'error', code: 'update_install_failed', message });
        }
        this.installedRecord = { version: record.version, notes: record.notes };
        await this.discardRecord(record);
        return this.setState({
            status: 'installed',
            version: record.version,
            notes: record.notes,
            activeTaskCount: 0
        });
    }

    private async submitRecord(record: ReadyUpdateRecord): Promise<UpdateState> {
        this.setState({ status: 'installing', version: record.version });
        let response: UpdateServiceResponse;
        try {
            response = await this.dependencies.submitToService(record);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return this.setState({ status: 'error', code: 'update_service_unavailable', message });
        }

        if (response.status === 'installed' && response.code === 'installed') {
            this.installedRecord = { version: record.version, notes: record.notes };
            await this.discardRecord(record);
            return this.setState({
                status: 'installed',
                version: record.version,
                notes: record.notes,
                activeTaskCount: 0
            });
        }
        if (response.status === 'busy') {
            return this.setState({ status: 'error', code: 'update_service_busy', message: response.code });
        }
        if (response.status === 'rejected') {
            await this.discardRecord(record);
            return this.setState({
                status: 'error',
                code: 'update_package_rejected',
                message: response.message || response.code
            });
        }
        await this.discardRecord(record);
        return this.setState({
            status: 'error',
            code: 'update_install_failed',
            message: response.message || response.code
        });
    }

    async restartToApplyUpdate(): Promise<boolean> {
        if (this.state.status !== 'installed' || !this.installedRecord) return false;
        const installed = this.installedRecord;
        const activeTasks = this.dependencies.getActiveTasks();
        this.setState({ status: 'restarting', version: installed.version });
        try {
            await this.dependencies.stopActiveTasks(activeTasks);
            await this.dependencies.flushState();
            if (!(await this.dependencies.prepareWindowsForQuit())) {
                this.setState({ ...installed, status: 'installed', activeTaskCount: 0 });
                return false;
            }
            this.dependencies.relaunch();
            this.dependencies.quit();
            return true;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.setState({ status: 'error', code: 'update_restart_failed', message });
            return false;
        }
    }

    private async discardRecord(record: Partial<ReadyUpdateRecord>): Promise<void> {
        if (
            typeof record.installerPath === 'string' &&
            path.dirname(path.resolve(record.installerPath)) === path.resolve(this.dependencies.stateDirectory)
        ) {
            await fs.promises.rm(record.installerPath, { force: true });
        }
        await fs.promises.rm(this.readyRecordPath, { force: true });
        this.pendingRecord = undefined;
    }
}
