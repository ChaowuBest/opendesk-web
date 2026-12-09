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

'use strict';

/**
 * OpenHarmony 平台原生依赖补齐。非 OHOS 平台直接跳过（零副作用）。
 *
 * 构建期有两个 native 包必须先加载成功：`lightningcss`（@tailwindcss/node 的
 * 依赖，构建配置一加载就 require）和 `@tailwindcss/oxide`（tailwind 扫描器）。
 * 它们上游没有发布 openharmony 变体，公共 registry 的元数据里也没有
 * `*-openharmony-arm64` 这一项 optionalDependencies，所以从 npmjs / npmmirror
 * 装出来的 node_modules 在本机跑 electron-vite build 会直接崩在 config 阶段：
 *
 *   Error: Cannot find module '../lightningcss.openharmony-arm64.node'
 *   Error: Cannot find native binding. ...
 *
 * 变体只有 OpenHarmony 社区镜像（npm.cnb.cool）编译发布，本脚本按主包已安装的
 * 版本用 `npm pack` 把 tarball 精确落盘（不触发整棵依赖树重新解算）。
 *
 * 前置条件：package.json 里 tailwind 家族锁定在 4.3.1 —— 只有该版本发布了
 * `@tailwindcss/oxide-openharmony-arm64`，升到更新版本 OHOS 侧就没有绑定可用。
 *
 * 本步骤幂等，已就位时不做任何改动，必须挂在每次 OHOS 构建前：npm 每次重建
 * 依赖树都会把这类「不在 lock 里」的变体当 extraneous 清掉。
 *
 * 用法: node scripts/prepare-ohos-native-deps.cjs
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.join(__dirname, '..');
const nodeModules = path.join(projectRoot, 'node_modules');

// OpenHarmony 社区镜像：目前唯一上架 openharmony 平台变体的源
const COMMUNITY_REGISTRY = 'https://npm.cnb.cool/OpenHarmonyPCDeveloper/npm/-/packages/';

// 构建期必须能 require 到 OHOS 绑定的 native 包
const NATIVE_PACKAGES = ['lightningcss', '@tailwindcss/oxide'];

const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function readInstalledVersion(name) {
    const manifest = path.join(nodeModules, name, 'package.json');
    try {
        return JSON.parse(fs.readFileSync(manifest, 'utf8')).version ?? null;
    } catch {
        return null;
    }
}

/** rename 到目标位置；跨设备（EXDEV）时退化为复制后删除。 */
function moveIntoPlace(src, dest) {
    try {
        fs.renameSync(src, dest);
    } catch (error) {
        if (error.code !== 'EXDEV') {
            throw error;
        }
        fs.cpSync(src, dest, { recursive: true, dereference: true });
        fs.rmSync(src, { recursive: true, force: true });
    }
}

function extractTarball(tarball, destDir) {
    // 解包暂存目录必须与目标同设备：OHOS 构建把 TMPDIR 指到 /data/storage/el2/base/temp，
    // 而 node_modules 在 /storage（HMDFS）上，os.tmpdir() 与目标跨设备时 rename 会报
    //   EXDEV: cross-device link not permitted
    // 因此暂存在 node_modules 内（与目标同一文件系统），moveIntoPlace 另留跨设备兜底。
    const staging = fs.mkdtempSync(path.join(nodeModules, '.ohos-native-extract-'));
    try {
        // npm 包的 tarball 顶层固定是 package/
        execFileSync('tar', ['-xzf', tarball, '-C', staging], { stdio: 'inherit' });
        fs.rmSync(destDir, { recursive: true, force: true });
        moveIntoPlace(path.join(staging, 'package'), destDir);
    } finally {
        fs.rmSync(staging, { recursive: true, force: true });
    }
}

function registries() {
    const candidates = [process.env.OPENDESK_OHOS_NPM_REGISTRY, COMMUNITY_REGISTRY];
    return candidates.filter(Boolean);
}

/** 按主包版本补装 `<name>-openharmony-<arch>` 变体（已存在则跳过）。 */
function ensurePlatformVariant(name) {
    const variant = `${name}-openharmony-${process.arch}`;
    const destDir = path.join(nodeModules, variant);
    const version = readInstalledVersion(name);
    if (version === null) {
        console.warn(`[ohos-native] 未安装 ${name}，跳过 ${variant} 补装`);
        return;
    }
    if (fs.existsSync(destDir)) {
        return;
    }

    console.log(`[ohos-native] 补装 OHOS 原生绑定: ${variant}@${version}`);
    const errors = [];
    for (const registry of registries()) {
        const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'ohos-native-pack-'));
        try {
            execFileSync(
                npmCommand,
                ['pack', `${variant}@${version}`, '--registry', registry, '--pack-destination', staging, '--silent'],
                { cwd: projectRoot, stdio: ['ignore', 'ignore', 'pipe'] }
            );
            const tarball = fs.readdirSync(staging).find((file) => file.endsWith('.tgz'));
            if (!tarball) {
                errors.push(`${registry}: 未取到 tarball`);
                continue;
            }
            extractTarball(path.join(staging, tarball), destDir);
            console.log(`[ohos-native] 已就位: ${variant}@${version}（源 ${registry}）`);
            return;
        } catch (error) {
            const detail = (error.stderr?.toString() || error.message).trim().split('\n').pop();
            errors.push(`${registry}: ${detail}`);
        } finally {
            fs.rmSync(staging, { recursive: true, force: true });
        }
    }

    throw new Error(
        `无法获取 ${variant}@${version}，尝试过的源：\n  ${errors.join('\n  ')}\n` +
            '  可用 OPENDESK_OHOS_NPM_REGISTRY 指定可用的镜像。'
    );
}

function verify() {
    for (const name of NATIVE_PACKAGES) {
        require(name);
    }
    console.log('[ohos-native] lightningcss / @tailwindcss/oxide 的 OHOS 绑定可用');
}

function main() {
    if (process.platform !== 'openharmony') {
        console.log('[ohos-native] 非 OpenHarmony 平台，跳过原生依赖适配。');
        return;
    }
    if (!fs.existsSync(nodeModules)) {
        console.warn('[ohos-native] 不存在 node_modules，跳过（先执行 npm install）');
        return;
    }

    for (const name of NATIVE_PACKAGES) {
        ensurePlatformVariant(name);
    }
    verify();
}

try {
    main();
} catch (error) {
    console.error(`[ohos-native] 失败: ${error.message}`);
    process.exit(1);
}
