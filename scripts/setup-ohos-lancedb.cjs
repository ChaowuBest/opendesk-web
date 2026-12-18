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
 * OpenHarmony 上补装 @opendesk-community/lancedb 的平台无关部分（JS 入口 + .d.ts）。
 *
 * 该包的 package.json 声明的 os 只有 darwin / linux / win32，npm 在 OpenHarmony 上
 * 会因平台不符拒绝安装（EBADPLATFORM），所以它在 package.json 里放在
 * optionalDependencies —— 让 npm install 直接跳过，不再整体失败。
 *
 * 但仓库需要它的类型：storage 里的 lance 后端 `import type` 它的 Connection / Table
 * 等类型，跳过安装会让 typecheck 报 TS2307。主包本身是纯 JS + 类型声明，原生绑定在
 * 同 scope 的平台包里，因此这里用 `npm pack` 直接把主包 tarball 解包到 node_modules
 * （绕开 npm 的 os 校验，不触发整棵依赖树重新解算）。
 *
 * 运行时语义不受影响：主包在、当前平台没有对应原生包，正是代码里既有的
 * "原生包未随安装分发" 路径 —— loadLanceSdk() 捕获 Cannot find native binding 后
 * 记为 unavailable，lanceNativeAvailable() 返回 false，存储层走其余后端。
 *
 * 幂等，非 OpenHarmony 平台零副作用；失败只告警，不中断 npm install。
 * 挂在 postinstall：npm 每次重建依赖树都会把这类不在依赖树里的目录当 extraneous 清掉。
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.join(__dirname, '..');
const nodeModules = path.join(projectRoot, 'node_modules');
const PACKAGE_NAME = '@opendesk-community/lancedb';
const destDir = path.join(nodeModules, ...PACKAGE_NAME.split('/'));

const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function installFromTarball(spec) {
    // 暂存目录放在 node_modules 内：OpenHarmony 上 os.tmpdir() 与 node_modules 可能跨设备，
    // rename 会报 EXDEV（参见 scripts/prepare-ohos-native-deps.cjs 的同款处理）。
    const staging = fs.mkdtempSync(path.join(nodeModules, '.ohos-lancedb-extract-'));
    try {
        execFileSync(npmCommand, ['pack', spec, '--pack-destination', staging, '--silent'], {
            cwd: projectRoot,
            stdio: ['ignore', 'ignore', 'pipe']
        });
        const tarball = fs.readdirSync(staging).find((file) => file.endsWith('.tgz'));
        if (!tarball) {
            throw new Error('npm pack 未产出 tarball');
        }
        execFileSync('tar', ['-xzf', path.join(staging, tarball), '-C', staging], { stdio: 'inherit' });
        fs.rmSync(destDir, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(destDir), { recursive: true });
        // npm 包的 tarball 顶层固定是 package/
        fs.renameSync(path.join(staging, 'package'), destDir);
    } finally {
        fs.rmSync(staging, { recursive: true, force: true });
    }
}

function main() {
    if (process.platform !== 'openharmony') {
        return;
    }
    if (!fs.existsSync(nodeModules)) {
        return;
    }
    if (fs.existsSync(path.join(destDir, 'package.json'))) {
        return;
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
    const spec = manifest.optionalDependencies?.[PACKAGE_NAME];
    if (!spec) {
        console.warn(`[ohos-lancedb] package.json 的 optionalDependencies 中没有 ${PACKAGE_NAME}，跳过`);
        return;
    }
    installFromTarball(`${PACKAGE_NAME}@${spec}`);
    console.log(`[ohos-lancedb] 已补装 ${PACKAGE_NAME}@${spec}（仅类型/JS 壳，原生绑定不适用于 OpenHarmony）`);
}

try {
    main();
} catch (error) {
    console.warn(`[ohos-lancedb] 补装失败，跳过（typecheck 会受影响）: ${error.message}`);
    process.exit(0);
}
