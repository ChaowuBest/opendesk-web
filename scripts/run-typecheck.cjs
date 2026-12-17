#!/usr/bin/env node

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
 * 类型检查门禁：运行 `tsc --noEmit`，过滤范围外的噪音后，任何错误都使命令失败。
 *
 * 为什么需要这层包装而不是在 npm script 里直接跑 `tsc --noEmit`：
 * - node_modules 下的第三方包会携带原始 TS 源码（如 @bitclub.ai/opendesk-office
 *   的 dist/vendor，当前有数百条内部错误），tsconfig 的 exclude 只作用于初始
 *   文件集，被 import 拉进来的文件仍会被检查，必须在这里按路径过滤；
 * - 测试目录（src/tests、embedBrowserUse/__tests__）有独立的宽松 ts-jest 配置，
 *   不按主 tsconfig 的口径计入门禁。
 *
 * 历史上这里还有一套"存量基线差集"机制（渐进式采纳 tsc），在存量错误清零后
 * 已移除；如今任何过滤范围之外的类型错误都会直接失败（issue #148 那类
 * "未定义标识符"从此在合入前被拦住）。
 *
 * 增量缓存：--incremental 把各文件的检查结果写入 node_modules/.cache 下的
 * tsbuildinfo，未变更文件（含其依赖闭包）跳过重查。tsc 会校验缓存与文件
 * 内容、tsconfig 选项的一致性，不一致时自动退回全量检查，无需手动失效。
 * 缓存放在 node_modules 下避免入库，npm ci 后首次运行自动重建。
 *
 * 引擎选择（--fast）：tsc 的增量缓存对"被广泛 import 的模块"几乎无效——改一个
 * 被几百个文件依赖的模块，反向依赖闭包≈全量，实测仍要 ~23s；只改叶子文件则
 * ~7s。--fast 在已安装 @typescript/native-preview（TypeScript 7 原生实现，bin
 * 名 tsgo）且当前平台的原生包可解析时改用它：全量 ~3s、热缓存 ~1.4s，都远低于
 * tsc 的 ~26s / ~7s。两种引擎的 tsbuildinfo 互不兼容，各用各的缓存文件。
 *
 * 引擎取不到就回退，不报错：--fast 只是"有就更快"的优化，本地门禁的目的是拦住
 * 类型错误，不是校验引擎本身。以下三种情况都自动落到 tsc，而不是让提交失败：
 * 没装 @typescript/native-preview；装了但当前平台没有预编译产物（npm 只发布
 * win32/linux/darwin，openharmony-arm64 等平台必然命中）；tsgo 真跑起来却崩溃
 * （缺 bundled lib.d.ts 之类）。回退时会打印一行原因，避免耗时莫名翻倍还查不到
 * 缘由。
 *
 * 默认入口 `npm run typecheck` 走 --fast；需要官方编译器口径时用
 * `npm run typecheck:tsc`（等价于 --tsc），或设置环境变量
 * OPENDESK_TYPECHECK_ENGINE=tsc|tsgo 临时锁定引擎。优先级：--tsc 高于环境变量，
 * 环境变量高于 --fast（CI 靠它在装了 @typescript/native-preview 的机器上强制回
 * 官方 tsc，见 Jenkinsfile 的 build-cli 阶段）。
 *
 * 引擎异常时先回退再判失败：子进程非 0 退出且输出里没有任何 `file(line,col):
 * error TSxxxx` 行（tsgo 的 panic 栈、配置错误、被信号杀死）时，若还能退到另一个
 * 引擎就退过去重跑；两个引擎都异常才判 exit 2 并打印原始输出。判异常要求"一行
 * 错误都没解析到"——node_modules 下第三方源码的错误早被过滤，不能反过来算失败。
 * 之所以不能只看解析到的错误行数直接放行：沙箱里跑 tsgo 缺 bundled lib.d.ts
 * 直接 panic 时曾被当成"0 条错误"静默通过。
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(ROOT, 'node_modules', '.cache', 'typecheck');
const TSGO_ENTRY = path.join(ROOT, 'node_modules', '@typescript', 'native-preview', 'bin', 'tsgo');
// tsgo 的 launcher（bin/tsgo）只是薄壳，真正的二进制在按平台命名的原生包里，
// 且只有运行期才解析
const TSGO_PLATFORM_ENTRY = path.join(
    ROOT,
    'node_modules',
    '@typescript',
    `native-preview-${process.platform}-${process.arch}`,
    'package.json'
);
const FAST = process.argv.includes('--fast');
const FORCE_TSC = process.argv.includes('--tsc');

/**
 * tsgo 是否真的能跑：主包的 bin 只是薄壳，真正的二进制在按平台命名的原生包里，
 * 且只有运行期才解析。npm 上只发布了 win32/linux/darwin 的产物，openharmony 等
 * 平台装上主包后 launcher 会直接抛 "Unable to resolve
 * @typescript/native-preview-<platform>-<arch>"，所以两个都得在。
 */
function hasTsgo() {
    return fs.existsSync(TSGO_ENTRY) && fs.existsSync(TSGO_PLATFORM_ENTRY);
}

function resolveEngine() {
    // 显式 CLI 参数优先：`npm run typecheck:tsc` 不应被遗留的环境变量改成 tsgo
    if (FORCE_TSC) return 'tsc';
    const forced = process.env.OPENDESK_TYPECHECK_ENGINE;
    if (forced === 'tsc') return 'tsc';
    if (forced === 'tsgo') {
        // 显式要求 tsgo 但本机没有可用产物时同样回退：本地门禁的目的是拦住类型
        // 错误，不是校验引擎本身，openharmony-arm64 这类平台不该因此提交不了
        if (hasTsgo()) return 'tsgo';
        console.warn(`[typecheck] 当前平台 ${process.platform}-${process.arch} 没有可用的 tsgo，改用 tsc 引擎`);
        return 'tsc';
    }
    if (!FAST) return 'tsc';
    if (!hasTsgo()) {
        // 只在"装了主包但缺平台产物"时提示：纯 tsc 环境（没装该包）保持安静
        if (fs.existsSync(TSGO_ENTRY)) {
            console.log(
                `[typecheck] 当前平台 ${process.platform}-${process.arch} 没有 @typescript/native-preview 的预编译产物，回退 tsc 引擎`
            );
        }
        return 'tsc';
    }
    return 'tsgo';
}

const rootNorm = ROOT.replace(/\\/g, '/');
const errorRe = /^(.+?)\((\d+),(\d+)\): (error TS\d+): (.*)$/;

/**
 * 跑一次指定引擎并解析结果。
 *
 * crashed 表示引擎自身没起来：启动失败，或输出里一行 `file(line,col): error
 * TSxxxx` 都没有却非 0 退出。引擎异常时输出只剩 panic 栈 / 配置错误 / 被信号
 * 杀死这类内容，若只看解析到的错误行数，崩溃会被静默当成"检查通过"。
 *
 * 注意只在 `parsedErrors === 0` 时判异常：node_modules 下第三方源码的错误有自己
 * 的退出码非 0，但早已被本脚本刻意忽略，不能反过来算失败。
 */
function runEngine(name, project = null) {
    // tsgo 与 tsc 的 tsbuildinfo 格式互不兼容，各用各的缓存文件；
    // 不同 project（主 tsconfig / tsconfig.preload.json）也要分开，否则缓存互相污染
    const cacheName = project ? `${name}-${project.replace(/[^\w.-]/g, '_')}` : name;
    const tsbuildinfo = path.join(CACHE_DIR, `${cacheName}.tsbuildinfo`);
    const entry = name === 'tsgo' ? TSGO_ENTRY : require.resolve('typescript/bin/tsc');
    const startedAt = Date.now();
    const projectArgs = project ? ['-p', project] : [];
    const res = spawnSync(
        process.execPath,
        [entry, ...projectArgs, '--noEmit', '--incremental', '--tsBuildInfoFile', tsbuildinfo, '--pretty', 'false'],
        {
            cwd: ROOT,
            encoding: 'utf-8',
            maxBuffer: 256 * 1024 * 1024
        }
    );

    const errors = [];
    // 解析到的全部错误行（含被过滤的 node_modules/测试目录）：用来区分
    // "只有被忽略范围的噪音"（引擎正常，退出码非 0 是噪音造成的）与"引擎崩溃"
    let parsedErrors = 0;
    for (const line of `${res.stdout || ''}\n${res.stderr || ''}`.split(/\r?\n/)) {
        const m = errorRe.exec(line.trim());
        if (!m) continue;
        parsedErrors++;
        const file = m[1].replace(/\\/g, '/');
        // node_modules（第三方包携带原始 TS 源码）与测试目录不计入门禁，
        // 详见仓库 tsconfig.json 的 exclude
        if (/(^|\/)node_modules\//.test(file)) continue;
        if (file.startsWith('src/tests/') || file.includes('/__tests__/')) continue;
        // 展示用：剔除消息中内嵌的仓库绝对路径，输出与机器无关
        errors.push(line.trim().split(rootNorm).join(''));
    }

    return {
        name,
        project,
        res,
        errors,
        elapsed: ((Date.now() - startedAt) / 1000).toFixed(1),
        raw: `${res.stdout || ''}${res.stderr || ''}`.trim(),
        crashed: res.error !== undefined || (errors.length === 0 && parsedErrors === 0 && res.status !== 0)
    };
}

function reportFailure({ name, project, res, raw }) {
    let reason = `退出码 ${res.status}`;
    if (res.error) {
        reason = res.error.message;
    } else if (res.status === null) {
        reason = `被信号 ${res.signal || 'unknown'} 终止`;
    }
    const scope = project ? `:${project}` : '';
    console.error(`[typecheck:${name}${scope}] 检查未完成（${reason}），未解析到任何类型错误。`);
    console.error('[typecheck] 引擎原始输出（末尾 40 行）：');
    for (const line of raw.split(/\r?\n/).slice(-40)) console.error(`  ${line}`);
}

fs.mkdirSync(CACHE_DIR, { recursive: true });

/**
 * 要检查的 project 列表。
 *
 * 主 tsconfig 覆盖 src/**\/*.ts，但**不含 preload.js**（allowJs 只让 TS 能 import JS，
 * 不检查 JS 自身）。preload 手写的 window.taskManagerAPI 因此长期游离在类型系统外：
 * 少写一个方法、写错通道名都不会被发现，只能等用户点到才暴露。
 * tsconfig.preload.json 单独对 preload.js 开 checkJs，并靠
 * src/renderer/taskManagerApi.d.ts 的契约把"漏方法"变成编译错误。
 */
const PROJECTS = [null, 'tsconfig.preload.json'];

let failed = false;

for (const project of PROJECTS) {
    const scope = project ? ` (${project})` : '';
    let result = runEngine(resolveEngine(), project);
    // tsgo 崩了不挡提交：那是引擎/环境问题而非类型错误，且 tsc 才是官方口径。把
    // tsgo 的原始输出留在日志里便于排查，再用 tsc 重跑一次，由 tsc 的结果裁决。
    if (result.crashed && result.name === 'tsgo') {
        console.warn(`[typecheck] tsgo 引擎未能正常运行${scope}，回退 tsc 引擎重跑。tsgo 原始输出：`);
        for (const line of result.raw.split(/\r?\n/).slice(-20)) console.warn(`  ${line}`);
        result = runEngine('tsc', project);
    }

    if (result.crashed) {
        reportFailure(result);
        process.exit(2);
    }

    console.log(
        `[typecheck:${result.name}${scope}] 本项目错误 ${result.errors.length} 条（不含 node_modules / 测试目录），耗时 ${result.elapsed}s`
    );

    if (result.errors.length > 0) {
        console.error(`[typecheck] 发现类型错误${scope}，请在合入前修复：`);
        for (const line of result.errors) console.error(`  ${line}`);
        failed = true;
    }
}

if (failed) process.exit(1);
