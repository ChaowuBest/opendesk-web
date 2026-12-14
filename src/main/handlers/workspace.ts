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
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { getRuntimePreferredSystemLanguages } from '../../locale/index.js';
import { getHarmonyBrowseRoots, getHarmonyRuntimeEnvironment } from '../../platforms/bridges/harmonyos/runtime.js';
import type { ChannelEvent, ChannelHandler, ServerChannel } from '../../utils/channel.js';
import { applyWorkspaceSelection } from '../applications/settings/workspace.js';
import { getWindowsDrives } from '../utils/drives.js';
import {
    listFileEntries,
    listWorkspaceEntries,
    readTextFile,
    resolveWorkspaceFilePath
} from '../utils/file-browser.js';
import { logger } from '../utils/logger.js';
import { Setting } from '../utils/setting.js';

type ChannelInvokeHandler = (event: ChannelEvent, ...args: any[]) => unknown | Promise<unknown>;

export interface WorkspaceHandlerOptions {
    getPreferredSystemLanguages?: () => readonly string[];
}

export function registerWorkspaceHandlers(
    channel: ServerChannel,
    handlerOptions?: WorkspaceHandlerOptions
): () => void {
    /** Shared regular-file validation and metadata for content reads and size-only queries. */
    async function readFileMetadata(filePath: string): Promise<{ systemPath: string; size: number }> {
        if (typeof filePath !== 'string' || !filePath) throw new Error('filePath is required');
        const systemPath = filePath.replace(/\//g, path.sep);
        const stats = await fs.promises.stat(systemPath);
        if (!stats.isFile()) throw new Error('not a file');
        return { systemPath, size: stats.size };
    }
    const getPreferredSystemLanguages =
        handlerOptions?.getPreferredSystemLanguages ?? (() => [...(getRuntimePreferredSystemLanguages() ?? [])]);

    const registeredChannels: string[] = [];
    const register = (name: string, handler: ChannelInvokeHandler) => {
        channel.handle(name, handler as ChannelHandler);
        registeredChannels.push(name);
    };

    register('workspace:getEffectiveWorkspace', () => {
        try {
            const workspace = Setting.getInstance().getEffectiveWorkspace();
            return { status: 'ok', data: workspace };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });
    register('workspace:setWorkspaceDirectory', async (_event, selectedPath: string) => {
        try {
            await applyWorkspaceSelection(selectedPath, {
                getPreferredSystemLanguages
            });
            return { status: 'ok', data: selectedPath };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });
    register('workspace:getRecentWorkspaces', () => {
        try {
            return { status: 'ok', data: Setting.getInstance().getRecentWorkspaces() };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });
    register('workspace:removeRecentWorkspace', (_event, workspacePath: string) => {
        try {
            Setting.getInstance().removeRecentWorkspace(workspacePath);
            return { status: 'ok' };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });
    // 获取 Windows 盘符列表
    register('workspace:listDrives', async () => {
        try {
            const drives = await getWindowsDrives();
            return { status: 'ok', data: drives };
        } catch (error: any) {
            console.error('Failed to list drives:', error);
            return { status: 'ok', data: [] };
        }
    });
    register(
        'workspace:listDirectory',
        async (
            _event,
            dirPath: string,
            opts?: { includeFiles?: boolean; extensions?: string[]; showHidden?: boolean }
        ) => {
            try {
                // 支持虚拟根目录路径（用于 Windows 盘符浏览）
                if (dirPath === '{DRIVE_ROOT}') {
                    if (process.platform === 'win32') {
                        const drives = await getWindowsDrives();
                        return { status: 'ok', data: drives };
                    } else {
                        dirPath = '/';
                    }
                }
                // 支持虚拟根目录路径（用于 OpenHarmony 家目录 + 应用沙箱）
                if (dirPath === '{OH_ROOT}') {
                    if ((process.platform as string) === 'openharmony') {
                        const runtime = getHarmonyRuntimeEnvironment();
                        return {
                            status: 'ok',
                            data: runtime
                                ? getHarmonyBrowseRoots(runtime).map((root) => ({
                                      name: root.kind === 'userHome' ? '家目录' : '应用沙箱',
                                      path: root.path,
                                      isDirectory: true
                                  }))
                                : []
                        };
                    } else {
                        dirPath = '/';
                    }
                }

                return { status: 'ok', data: await listWorkspaceEntries(dirPath, opts) };
            } catch {
                return { status: 'ok', data: [] };
            }
        }
    );
    register('workspace:renameEntry', async (_event, oldPath: string, newName: string) => {
        try {
            const dir = path.dirname(oldPath);
            const newPath = path.join(dir, newName).replace(/\\/g, '/');
            await fsPromises.rename(oldPath, newPath);
            return { status: 'ok', data: newPath };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });
    register('workspace:createDirectory', async (_event, parentPath: string, dirName: string) => {
        try {
            const newPath = path.join(parentPath, dirName).replace(/\\/g, '/');
            await fsPromises.mkdir(newPath, { recursive: false });
            return { status: 'ok', data: newPath };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });
    register('workspace:deleteEntry', async (_event, entryPath: string) => {
        try {
            const stat = await fsPromises.stat(entryPath);
            if (stat.isDirectory()) {
                await fsPromises.rm(entryPath, { recursive: true, force: true });
            } else {
                await fsPromises.unlink(entryPath);
            }
            return { status: 'ok' };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });

    // 检查文件是否存在
    register('fs:fileExists', async (_event, filePath) => {
        try {
            const exists = fs.existsSync(filePath);
            return { status: 'ok', data: exists };
        } catch (error: any) {
            logger.error('checking file exists failed', error);
            return { status: 'error', message: error.message };
        }
    });
    register('fs:getPathType', async (_event, filePath) => {
        try {
            // 将正斜杠路径转换回系统路径格式（Windows需要反斜杠）
            const systemPath = filePath.replace(/\//g, path.sep);
            const stats = await fs.promises.stat(systemPath);
            if (stats.isFile()) {
                return { status: 'ok', data: 'file' };
            } else if (stats.isDirectory()) {
                return { status: 'ok', data: 'directory' };
            } else {
                return { status: 'ok', data: null };
            }
        } catch (error: any) {
            // 如果路径不存在或无法访问，返回null
            if (error.code === 'ENOENT') {
                return { status: 'ok', data: null };
            }
            return { status: 'error', message: error.message };
        }
    });

    // 列出目录内容（仅一层），用于工作空间文件浏览器的按需展开。
    // 返回条目按：目录在前 + 名称不区分大小写排序。
    register('fs:listDirectory', async (_event, dirPath: string) => {
        try {
            return { status: 'ok', data: await listFileEntries(dirPath) };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });

    // 读取文本文件内容，用于工作空间预览/编辑面板。
    // maxBytes <= 0 或未提供时不限制体积，直接读取全文。
    register('fs:readTextFile', async (_event, filePath: string, maxBytes?: number) => {
        try {
            return { status: 'ok', data: await readTextFile(filePath, maxBytes) };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });

    register('fs:getFileSize', async (_event, filePath) => {
        try {
            const { size } = await readFileMetadata(filePath);
            return { status: 'ok', data: size };
        } catch (error) {
            return { status: 'error', message: error instanceof Error ? error.message : String(error) };
        }
    });

    // 写入文本文件，供工作空间编辑器保存文件使用。
    register('fs:writeTextFile', async (_event, filePath: string, content: string) => {
        try {
            if (typeof filePath !== 'string' || filePath.length === 0) {
                return { status: 'error', message: 'filePath is required' };
            }
            if (typeof content !== 'string') {
                return { status: 'error', message: 'content must be a string' };
            }
            const systemPath = filePath.replace(/\//g, path.sep);
            await fs.promises.writeFile(systemPath, content, 'utf8');
            return { status: 'ok', data: true };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });

    // 将文件路径解析为规范化的绝对路径（使用正斜杠）。
    // 支持：相对路径（基于工作空间根目录）、Windows 反斜杠、~ 展开、
    // MSYS/WSL/沙箱视图盘符路径（/c/...、/mnt/c/...、/C/...）。
    register('fs:resolveFilePath', (_event, filePath: string) => {
        try {
            return {
                status: 'ok',
                data: resolveWorkspaceFilePath(filePath, Setting.getInstance().getEffectiveWorkspace())
            };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });

    return () => {
        for (const name of registeredChannels) {
            channel.removeHandler(name);
        }
    };
}
