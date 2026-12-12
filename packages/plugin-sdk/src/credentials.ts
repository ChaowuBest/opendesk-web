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

export interface PluginCredentialStore<T extends object> {
    read(): T | null;
    write(value: T): void;
    clear(): void;
    readonly filePath: string;
}

/**
 * 插件私有凭据文件存储。文件位于插件 dataDir 内，写入时使用 0600 权限并原子替换，
 * 避免宿主进程崩溃时留下半截 JSON。
 */
export function createPluginCredentialStore<T extends object>(
    dataDir: string,
    fileName: string
): PluginCredentialStore<T> {
    const safeName = path.basename(fileName);
    if (safeName !== fileName) {
        throw new Error(`plugin.invalid_credential_file:${fileName}`);
    }
    const filePath = path.join(dataDir, safeName);

    return {
        filePath,
        read() {
            try {
                const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
                return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as T) : null;
            } catch {
                return null;
            }
        },
        write(value) {
            fs.mkdirSync(dataDir, { recursive: true });
            const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
            fs.writeFileSync(temporary, JSON.stringify(value, null, 2), {
                encoding: 'utf8',
                mode: 0o600
            });
            fs.renameSync(temporary, filePath);
        },
        clear() {
            fs.rmSync(filePath, { force: true });
        }
    };
}
