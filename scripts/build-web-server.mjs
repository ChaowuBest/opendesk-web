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
 * 构建纯 Node 的 Web 服务入口（src/main/web-main.ts → dist/web-server/opendesk-web.mjs）。
 *
 * 打包方式与 CLI（esbuild.config.ts）一致：单文件 ESM、原生模块保持 external。
 * 产物与 dist/cli/opendesk 同深度，源码里基于 import.meta.url 的相对路径（如 ../../dist/renderer）
 * 解析结果不变；工作线程复用同一个文件（web-main 在非主线程时按 worker 初始化）。
 *
 * 'electron' 不能 external：部分只在桌面端执行的模块经懒加载打进了包，静态 import 会被提升到顶层，
 * 运行时找不到 electron 包就无法启动；打进包后这些模块只在真正执行时才求值。
 *
 * 运行：node dist/web-server/opendesk-web.mjs --host 0.0.0.0 --port 8080 --token <令牌>
 * 前置：npm run build（产出 dist/renderer 与内置插件）。
 */

import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outfile = path.join(root, 'dist', 'web-server', 'opendesk-web.mjs');

const BANNER = `import { createRequire as __banner_createRequire } from 'node:module';
const __createRequire = __banner_createRequire(import.meta.url);
`;

/** esbuild 对 ESM 产物里的动态 require 会直接抛错，改为走 createRequire（与 CLI 构建相同） */
function patchDynamicRequire(file) {
    const text = readFileSync(file, 'utf8');
    const pattern =
        /if\s*\(typeof require\s*(?:!==\s*"undefined"|<"u")\s*\)\s*return require\.apply\(this,\s*arguments\)\s*;\s*throw\s+Error\(\s*'Dynamic require of "'\s*\+\s*(\w+)\s*\+\s*'" is not supported'\s*\)/g;
    const patched = text.replace(
        pattern,
        'if (typeof require !== "undefined") return require.apply(this, arguments); return __createRequire($1)'
    );
    if (patched !== text) writeFileSync(file, patched, 'utf8');
}

await build({
    absWorkingDir: root,
    entryPoints: [path.join(root, 'src', 'main', 'web-main.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    minify: true,
    treeShaking: true,
    sourcemap: false,
    legalComments: 'none',
    banner: { js: BANNER },
    external: [
        '@earendil-works/pi-tui',
        'node-screenshots',
        'vectra',
        'number-to-alphabet',
        'esbuild',
        'unpdf',
        'better-sqlite3',
        'sqlite-vec',
        'canvas'
    ],
    logLevel: 'warning'
});
patchDynamicRequire(outfile);

process.stdout.write(`[build] web server → ${path.relative(root, outfile)}\n`);
