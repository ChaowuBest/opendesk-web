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
import { fileURLToPath } from 'node:url';
import { skillRegistry } from '../applications/skillmgr/utils/skill-registry.js';
import { logger } from '../utils/logger.js';
import { getOpendeskDirectory } from '../utils/setting.js';

export interface BundledSkillsOptions {
    appPath?: string;
    baseDir?: string;
}

const DEFAULT_MAIN_DIR = fileURLToPath(new URL('..', import.meta.url));

/**
 * 解析内置 skills 目录：优先用 SkillRegistry，再依次回退到 main / appPath 相对目录。
 */
export function resolveBundledSkillsDir(options: BundledSkillsOptions = {}): string | null {
    const fromRegistry = skillRegistry.getBundledSkillsDirectory();
    if (fs.existsSync(fromRegistry)) {
        return fromRegistry;
    }

    const candidates: string[] = [];
    const baseDir = options.baseDir ?? DEFAULT_MAIN_DIR;
    candidates.push(path.join(baseDir, 'applications', 'skills', 'resources'));
    if (options.appPath) {
        candidates.push(
            path.join(options.appPath, 'applications', 'skills', 'resources'),
            path.join(options.appPath, 'src', 'main', 'applications', 'skills', 'resources')
        );
    }
    const cwd = process.cwd();
    candidates.push(
        path.join(cwd, 'applications', 'skills', 'resources'),
        path.join(cwd, 'src', 'main', 'applications', 'skills', 'resources')
    );

    for (const dir of candidates) {
        if (fs.existsSync(dir)) {
            return dir;
        }
    }
    return null;
}

function copyRecursive(src: string, dest: string): void {
    const stat = fs.statSync(src);
    if (stat.isDirectory()) {
        fs.mkdirSync(dest, { recursive: true });
        for (const child of fs.readdirSync(src)) {
            copyRecursive(path.join(src, child), path.join(dest, child));
        }
    } else {
        fs.copyFileSync(src, dest);
    }
}

/**
 * 仅在首次运行时将内置 skills 拷贝到用户的 apps/skills/resources。
 * 若用户技能目录已存在（含用户删除后的空目录），不再覆盖以保留用户变更。
 */
export async function installBundledSkillsIfNeeded(options: BundledSkillsOptions = {}): Promise<void> {
    try {
        const appDir = getOpendeskDirectory();
        const userSkillsDirPath = path.join(appDir, 'apps', 'skills', 'resources');
        if (fs.existsSync(userSkillsDirPath)) {
            return;
        }

        const bundledSkillsDir = resolveBundledSkillsDir(options);
        if (!bundledSkillsDir) {
            logger.warn('installBundledSkillsIfNeeded: 未找到内置 skills 目录，跳过拷贝');
            return;
        }

        const userSkillsDir = skillRegistry.getSkillsDirectory();
        const entries = fs.readdirSync(bundledSkillsDir, { withFileTypes: true });
        for (const ent of entries) {
            const srcPath = path.join(bundledSkillsDir, ent.name);
            const destPath = path.join(userSkillsDir, ent.name);
            copyRecursive(srcPath, destPath);
        }
    } catch (error) {
        logger.error('installBundledSkillsIfNeeded failed', error);
    }
}
