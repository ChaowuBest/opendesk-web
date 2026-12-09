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
 * office 预构建大包的外置插件。
 *
 * `@bitclub.ai/opendesk-office` 的 dist/main.js（15MB）、dist/sheets-main.js（15MB）、
 * dist/word-main.js（1MB）是包自带的预构建产物，只有升级该包才会变。但 main 进程构建
 * 每次都要把它们重新 parse + tree-shake + render 一遍：实测 main 的 transform+render
 * 27s 里有 21s 花在这三个文件上（把它们 stub 掉后只要 6s）。
 *
 * scripts/build-electron.cjs 会用同一份 electron.vite.config.ts 单独构建这三个入口，
 * 产物按「office 包文件签名 + 构建配置签名」缓存到 node_modules/.cache/opendesk-office-main。
 * 缓存命中时本插件生效：
 *
 *   1. resolveId 把这三个模块标记为 external，rollup 不再解析它们的源码；
 *   2. renderChunk 把 external 占位 specifier 改写成相对当前 chunk 的真实路径；
 *   3. generateBundle 把缓存目录里的产物原样 emit 进 bundle。
 *
 * 未设置 OPENDESK_OFFICE_PREBUILT_DIR 时插件完全不介入，行为与改动前一致
 * （`electron-vite dev`、直接跑 `electron-vite build` 都走这条路径）。
 */

import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

const PREFIX = 'opendesk-office-prebuilt:';
/** 只对可能的候选 specifier 做二次解析，避免给每个 import 都加一次 resolve */
const CANDIDATE_RE = /(?:^|\/)(?:main|word-main|sheets-main)\.js$/;

function normalizePath(id: string): string {
    return id.replaceAll('\\', '/');
}

function walkFiles(dir: string, out: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkFiles(full, out);
        else out.push(full);
    }
    return out;
}

export interface OfficePrebuiltOptions {
    /** 缓存目录；缺省时插件不启用 */
    cacheDir?: string;
    /** chunk 名 → 该模块的绝对路径 */
    modules: Record<string, string>;
}

export function officePrebuilt(options: OfficePrebuiltOptions): Plugin {
    const cacheDir = options.cacheDir;
    const byFile = new Map(Object.entries(options.modules).map(([name, file]) => [normalizePath(file), name]));

    /**
     * 缓存目录可用吗？除了目录存在，还必须三个入口 chunk 都在。
     *
     * 不校验的后果很隐蔽：resolveId 照样把模块标记 external、renderChunk 照样把
     * import 改写成 chunks/<name>.js，但 generateBundle 没东西可搬，产物里指向
     * 不存在的文件，运行时才 ERR_MODULE_NOT_FOUND。宁可退回内联打包。
     *
     * 每次调用都重新判断（只 stat 三个文件，代价可忽略）而不是在创建时算一次：
     * 单次构建内有锁保护缓存不会被删，但这个插件也可能在别的编排里被复用。
     */
    const cacheUsable = (): boolean => {
        if (!cacheDir) return false;
        const chunksDir = path.join(cacheDir, 'chunks');
        return Object.keys(options.modules).every((name) => fs.existsSync(path.join(chunksDir, `${name}.js`)));
    };

    return {
        name: 'opendesk:office-prebuilt',
        // 必须跑在 vite:resolve 之前：解析器一旦返回绝对路径，后面的 resolveId 就不再被调用
        enforce: 'pre',
        apply: 'build',
        buildStart() {
            if (cacheDir && !cacheUsable()) {
                // 用 console.warn 而不是 this.warn：宿主 main 配置的 onwarn 会把未知
                // code（这里是 PLUGIN_WARNING）当成构建失败抛出，那样「优雅降级为内联」
                // 就变成了直接构建失败。这条只是提示，不该中断构建。
                console.warn(
                    `[build] office 预构建缓存不完整（缺少 ${path.join(cacheDir, 'chunks')} 下的入口 chunk），` +
                        '本次改为内联打包这三个大包。'
                );
            }
        },
        resolveId(source, importer) {
            if (!cacheUsable() || !CANDIDATE_RE.test(source)) return null;
            // 三个大包只被 dist/office-host.js 以相对路径 import，这里直接按 importer 展开
            if (!importer) return null;
            const absolute = normalizePath(path.resolve(path.dirname(importer), source));
            const name = byFile.get(absolute);
            if (!name) return null;
            return { id: `${PREFIX}${name}`, external: true };
        },
        renderChunk(code, chunk) {
            if (!cacheUsable() || !code.includes(PREFIX)) return null;
            let out = code;
            for (const name of Object.keys(options.modules)) {
                const specifier = `${PREFIX}${name}`;
                if (!out.includes(specifier)) continue;
                // 缓存产物的入口固定在 chunks/<name>.js，按当前 chunk 所在目录算相对路径
                const relative = path.posix.relative(path.posix.dirname(chunk.fileName), `chunks/${name}.js`);
                const target = relative.startsWith('.') ? relative : `./${relative}`;
                out = out
                    .replaceAll(`"${specifier}"`, JSON.stringify(target))
                    .replaceAll(`'${specifier}'`, JSON.stringify(target));
            }
            return out === code ? null : { code: out, map: null };
        },
        generateBundle(_options, bundle) {
            if (!cacheUsable()) return;
            // chunks 与 assets 都要搬：chunks 是三个大包本身及其被切出来的公共 chunk，
            // assets 是它们模块图里 ?asset 导入的隐式资产（如 slides 的 harfbuzz wasm）。
            // 后者只有在这段子构建里才会被 emit —— 主构建已经把它们外置了，不会再产出。
            // pdfjs / ironcalc 等公共资产不走这里：子构建不再带 openDeskOfficeMainBuildPlugin，
            // 那些由主构建的同一个插件照常 emit，重复 emit 会触发 FILE_NAME_CONFLICT。
            for (const dirName of ['chunks', 'assets']) {
                const sourceDir = path.join(cacheDir!, dirName);
                if (!fs.existsSync(sourceDir)) continue;
                for (const file of walkFiles(sourceDir)) {
                    const fileName = `${dirName}/${path.relative(sourceDir, file).replaceAll(path.sep, '/')}`;
                    // 主构建同名产物以主构建为准，避免重复 emit 直接报错
                    if (bundle[fileName] !== undefined) continue;
                    this.emitFile({ type: 'asset', fileName, source: fs.readFileSync(file) });
                }
            }
        }
    };
}
