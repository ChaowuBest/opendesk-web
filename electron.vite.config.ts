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

import { defineConfig } from 'electron-vite';
import type { UserConfig } from 'electron-vite';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import { createRequire } from 'node:module';
import { normalizePath } from 'vite';
import { parallelMinify } from './scripts/vite-parallel-minify';
import { officePrebuilt } from './scripts/vite-office-prebuilt';
import {
    createOpenDeskOfficeRendererViteConfig,
    createOpenDeskOfficeViteAliases,
    openDeskOfficeEntries,
    openDeskOfficeMainBuildPlugin
} from '@bitclub.ai/opendesk-office/vite';

/**
 * office 自带的三个预构建大包（合计 ~31MB 源码）。它们在 main 图里只被
 * dist/office-host.js 动态 import，升级包之前内容不会变，因此由
 * scripts/build-electron.cjs 单独构建并缓存，main 构建时外置（见 vite-office-prebuilt.ts）。
 * chunk 名沿用原来 manualChunks 的命名，产物落在 chunks/<name>.js。
 */
const OFFICE_MAIN_ENTRIES = {
    'opendesk-office-slides-main': createRequire(import.meta.url).resolve('@bitclub.ai/opendesk-office/main'),
    'opendesk-office-word-main': createRequire(import.meta.url).resolve('@bitclub.ai/opendesk-office/word-main'),
    'opendesk-office-sheets-main': createRequire(import.meta.url).resolve('@bitclub.ai/opendesk-office/sheets-main')
};

/** main 进程的全部 entry */
const MAIN_ENTRIES = {
    main: path.join(__dirname, 'src', 'main', 'startup', 'bootstrap.ts'),
    // main.ts 必须是显式 entry：否则它只能经 bootstrap 的动态 import 打进
    // chunks 子目录，main.ts 内 __dirname 相对路径（preload、worker 等）全部失效
    app: path.join(__dirname, 'src', 'main', 'main.ts'),
    worker: path.join(__dirname, 'src', 'main', 'worker.ts'),
    'filemgr-migration-worker': path.join(__dirname, 'src/main/services/storage/migrations/worker.ts'),
    'task-search-worker': path.join(__dirname, 'src', 'main', 'services', 'task-search', 'worker.ts'),
    'workflow-runtime-worker': path.join(
        __dirname,
        'src',
        'main',
        'applications',
        'workflowMgr',
        'run',
        'runtime',
        'worker.ts'
    )
};

/** renderer 的全部 entry */
const RENDERER_ENTRIES = {
    index: path.join(__dirname, 'src', 'renderer', 'index.html'),
    application: path.join(__dirname, 'src', 'renderer', 'application.html'),
    application_window: path.join(__dirname, 'src', 'renderer', 'application_window.html'),
    logview_window: path.join(__dirname, 'src', 'renderer', 'logview_window.html'),
    floatpage: path.join(__dirname, 'src', 'renderer', 'floatpage.html'),
    quickcapture_overlay: path.join(__dirname, 'src', 'renderer', 'quickcapture_overlay.html'),
    task_status_widget: path.join(__dirname, 'src', 'renderer', 'task_status_widget.html'),
    slides_editor: path.join(__dirname, 'src', 'renderer', 'slides_editor.html'),
    word_editor: path.join(__dirname, 'src', 'renderer', 'word_editor.html'),
    sheets_editor: path.join(__dirname, 'src', 'renderer', 'sheets_editor.html'),
    pdf_editor: path.join(__dirname, 'src', 'renderer', 'pdf_editor.html')
};

/**
 * 按 OPENDESK_VITE_GROUP（逗号分隔的 entry 名）过滤 entry；未设置时返回全部。
 * 分组策略由 scripts/build-electron.cjs 持有，这里只负责按名单裁剪。
 * 配置加载时三个环境都会被求值，因此只对当前 OPENDESK_VITE_TARGET 生效，
 * 其余环境的 entry 保持完整（它们不会被构建）。
 *
 * 空字符串等价于「未设置」：两个函数必须用同一个判定，否则会出现
 * 「构建全部 entry 却不清理 outDir / 不拷 publicDir」的不一致状态。
 */
function currentGroup(): string | undefined {
    const group = process.env.OPENDESK_VITE_GROUP;
    return group === undefined || group.trim() === '' ? undefined : group;
}

function pickEntries<T extends Record<string, string>>(entries: T, target: string): Record<string, string> {
    const group = currentGroup();
    if (group === undefined || process.env.OPENDESK_VITE_TARGET !== target) return entries;
    const picked: Record<string, string> = {};
    for (const key of group.split(',').map((item) => item.trim())) {
        if (!key) continue;
        const entry = entries[key];
        if (entry === undefined) throw new Error(`[vite] ${target} 没有名为 ${key} 的 entry`);
        picked[key] = entry;
    }
    if (Object.keys(picked).length === 0) throw new Error('[vite] OPENDESK_VITE_GROUP 不能为空');
    return picked;
}

/** 分组并行构建时由 build-electron.cjs 统一清空 outDir，各进程不能再清 */
function isGrouped(target: string): boolean {
    return currentGroup() !== undefined && process.env.OPENDESK_VITE_TARGET === target;
}

/**
 * 推导渲染进程的 esbuild target（如 chrome142）。
 *
 * 必须与 electron-vite 内部给 renderer 推的 chrome 目标一致，否则压缩阶段会把
 * 新版语法降级回旧形态（实测 `using` 声明降到 es2022 后膨胀 20 倍）。
 * electron-vite 没有导出这个函数，所以用 electron-to-chromium 的版本表自行推导；
 * 拿不到时退回 undefined，让 esbuild 用默认目标，绝不写死一个会随 electron 升级失配的
 * 版本号。
 */
function resolveRendererTarget(): string | undefined {
    try {
        const versions = createRequire(import.meta.url)('electron-to-chromium/versions') as Record<string, string>;
        const electronVersion = createRequire(import.meta.url)('electron/package.json').version as string;
        const major = electronVersion.split('.')[0];
        // 取该大版本里最高的次版本，兼容 39.8.10 这种补丁位
        let best: string | undefined;
        for (const key of Object.keys(versions)) {
            if (key.split('.')[0] !== major) continue;
            if (best === undefined || Number(key.split('.')[1]) > Number(best.split('.')[1])) best = key;
        }
        const chrome = best === undefined ? undefined : versions[best];
        return chrome === undefined ? undefined : `chrome${chrome}`;
    } catch {
        return undefined;
    }
}

export default defineConfig(({ mode }) => {
    const isProd = mode === 'production';
    const buildTime = new Date().toISOString();
    const openDeskOfficeAliases = createOpenDeskOfficeViteAliases();
    const openDeskOfficeRendererConfig = createOpenDeskOfficeRendererViteConfig();
    // 生产构建的 JS 压缩交给 parallelMinify（worker 线程池并行），vite 自带的串行
    // minify 必须关掉，否则每个 chunk 会被串行压两遍；cssMinify 要显式打开（默认跟随 minify）。
    // 每个环境各用一个实例：插件实例持有自己的线程池，main 与 preload 共用一份会互相
    // 覆盖 pool 状态（同一进程内先 main 后 preload，closeBundle 可能关掉另一方的池）。
    const mainMinifyPlugin = parallelMinify({ enabled: isProd });
    const preloadMinifyPlugin = parallelMinify({ enabled: isProd });
    // renderer 的压缩 target 跟随 electron 实际内置的 chrome 版本，与基线一致。
    // 主 build.target 设 esnext 只为跳过 vite 那轮串行转译，真正决定产物的是本插件。
    const rendererTarget = resolveRendererTarget();
    const rendererMinifyPlugin = parallelMinify({ enabled: isProd, target: rendererTarget });
    // 缓存命中时（scripts/build-electron.cjs 设置该变量）把 office 三个大包外置
    const officePrebuiltPlugin = officePrebuilt({
        cacheDir: process.env.OPENDESK_OFFICE_PREBUILT_DIR,
        modules: OFFICE_MAIN_ENTRIES
    });

    const mainConfig: NonNullable<UserConfig['main']> = {
        define: {
            __BUILD_TIME__: JSON.stringify(buildTime),
            __IS_DEV__: JSON.stringify(!isProd)
        },
        resolve: {
            alias: {
                ...openDeskOfficeAliases
            }
        },
        publicDir: path.join(__dirname, 'resources', 'main'),
        plugins: [openDeskOfficeMainBuildPlugin, tailwindcss(), mainMinifyPlugin, officePrebuiltPlugin],
        build: {
            outDir: 'dist/main',
            emptyOutDir: !isGrouped('main'),
            // 生产环境关闭 sourcemap 以减小体积和内存占用
            sourcemap: !isProd,
            // 生产环境启用压缩（由 mainMinifyPlugin 并行完成）
            minify: false,
            cssMinify: isProd,
            rollupOptions: {
                output: {
                    manualChunks(id) {
                        const normalizedId = id.replaceAll('\\', '/');
                        if (/\/@bitclub\.ai\/opendesk-office\/dist\/main\.js$/.test(normalizedId)) {
                            return 'opendesk-office-slides-main';
                        }
                        if (/\/@bitclub\.ai\/opendesk-office\/dist\/word-main\.js$/.test(normalizedId)) {
                            return 'opendesk-office-word-main';
                        }
                        if (/\/@bitclub\.ai\/opendesk-office\/dist\/sheets-main\.js$/.test(normalizedId)) {
                            return 'opendesk-office-sheets-main';
                        }
                    }
                },
                input: pickEntries(MAIN_ENTRIES, 'main'),
                onwarn(warning, warn) {
                    // 忽略 Tailwind CSS 的 sourcemap 警告
                    if (warning.message?.includes('@tailwindcss/vite')) {
                        return;
                    }
                    const normalizedWarningMessage = warning.message?.replaceAll('\\', '/');
                    if (
                        warning.code === 'UNUSED_EXTERNAL_IMPORT' &&
                        (normalizedWarningMessage?.includes('@bitclub.ai/opendesk-office/dist/') ||
                            normalizedWarningMessage?.includes('/packages/opendesk-office/dist/'))
                    ) {
                        warn(warning);
                        return;
                    }
                    // MODULE_LEVEL_DIRECTIVE: node_modules 中 React 组件库的 "use client" RSC 指令，打包时被忽略，属无害警告
                    const safeWarnings: readonly string[] = ['CIRCULAR_DEPENDENCY', 'MODULE_LEVEL_DIRECTIVE'];
                    if (warning.code !== undefined && safeWarnings.includes(warning.code)) {
                        warn(warning);
                        return;
                    }
                    throw new Error(`[Rollup Warning] ${warning.code}: ${warning.message}`);
                }
            }
        }
    };

    const config: UserConfig = {
        main: mainConfig,
        preload: {
            resolve: { alias: openDeskOfficeAliases },
            plugins: [tailwindcss(), preloadMinifyPlugin],
            build: {
                outDir: 'dist/preload',
                // 生产环境关闭 sourcemap，preload 脚本体积小但也会被打包进 ASAR
                sourcemap: !isProd,
                minify: false,
                cssMinify: isProd,
                rollupOptions: {
                    input: {
                        index: path.join(__dirname, 'src', 'renderer', 'preload.js'),
                        quickcapture_overlay: path.join(
                            __dirname,
                            'src',
                            'renderer',
                            'quickcapture_overlay_preload.js'
                        ),
                        webviewPreload: path.join(__dirname, 'src', 'renderer', 'webviewPreload.js'),
                        slidesPreload: openDeskOfficeEntries.slides.preload,
                        wordPreload: openDeskOfficeEntries.word.preload,
                        sheetsPreload: openDeskOfficeEntries.sheets.preload,
                        pdfPreload: openDeskOfficeEntries.pdf.preload
                    },
                    output: {
                        format: 'cjs',
                        entryFileNames: '[name].js'
                    },
                    onwarn(warning, warn) {
                        // 忽略 Tailwind CSS 的 sourcemap 警告
                        if (warning.message?.includes('@tailwindcss/vite')) {
                            return;
                        }
                        // 忽略 node_modules 中 "use client" 指令（React 组件库 RSC 标记）警告
                        if (warning.code === 'MODULE_LEVEL_DIRECTIVE') {
                            return;
                        }
                        warn(warning);
                    }
                }
            }
        },
        renderer: {
            ...openDeskOfficeRendererConfig,
            optimizeDeps: {
                ...openDeskOfficeRendererConfig.optimizeDeps,
                // Word 渲染器必须留在 office 包的 exclude 里：它内部有
                // pdf.worker.min.mjs?url 这类资产导入，一旦被预打包，产物里会残留裸 ?url
                // 说明符，import-analysis 找不到模块，docx 就停在加载中。
                // 代价是它的 React 只能来自扫描结果，而 entries 不参与 Vite 的缓存 hash：
                // 扫描一失效就只能靠旧缓存续命，改配置也不会重建。这里显式 include React，
                // 既兜住扫描失败，也参与缓存 hash，保证配置变更后旧缓存必然失效。
                // 以下条目都经过删除后跑 office-editor-react-prebundle.test.ts 的反向验证，
                // 删掉会让编辑器退化到 node_modules 源码路径：
                //   react               → Slides 入口直接引用
                //   react-dom           → docs 的 Ribbon.tsx 用 createPortal，被 exclude 的
                //                         Word 渲染器子树同样需要预打包版本，否则两套 React 并存
                //   react-dom/client    → 三个入口都用 createRoot
                //   react/jsx-dev-runtime → dev 下 automatic JSX 的运行时
                // react/jsx-runtime 单看现有用例删掉不会失败（dev 只走 jsx-dev-runtime），
                // 保留是为了让生产构建的 automatic JSX 也有现成产物；它同样参与缓存 hash。
                include: [
                    ...(openDeskOfficeRendererConfig.optimizeDeps.include ?? []),
                    'react',
                    'react-dom',
                    'react-dom/client',
                    'react/jsx-runtime',
                    'react/jsx-dev-runtime'
                ],
                // 扫描入口会被 Vite 当作 glob，Windows 路径里的反斜杠会被当成转义符。
                entries: openDeskOfficeRendererConfig.optimizeDeps.entries.map(normalizePath)
            },
            base: './',
            publicDir: path.join(__dirname, 'resources', 'renderer'),
            plugins: [tailwindcss(), rendererMinifyPlugin],
            // `?worker` / `new Worker(new URL(...))` 子构建走的是独立 rollup，不经过上面
            // 的插件，也不再被 build.minify 覆盖；主构建关掉全局 minify 后它们会完全不压缩
            // （实测 docs 的 parse-worker 从 682KB 涨到 1537KB）。这里给它单独挂一份
            // inline 的压缩插件：子产物少而小，用当前线程直接压即可。
            // target 必须与 rendererTarget 一致：主 build.target 是 esnext，worker 拿不到
            // electron-vite 推导的 chrome 目标，写死 es2022 会把 ES2023+ 语法降级。
            worker: {
                plugins: () => [parallelMinify({ enabled: isProd, target: rendererTarget, inline: true })]
            },
            resolve: {
                ...openDeskOfficeRendererConfig.resolve,
                alias: {
                    '@': path.resolve(__dirname, 'src'),
                    ...openDeskOfficeAliases
                }
            },
            build: {
                outDir: 'dist/renderer',
                emptyOutDir: !isGrouped('renderer'),
                // 分组并行时多个进程会同时拷贝 publicDir，改为由 build-electron.cjs 统一拷贝一次
                copyPublicDir: !isGrouped('renderer'),
                // 生产环境关闭 sourcemap（renderer 体积最大，节省最明显）
                sourcemap: !isProd,
                // 压缩与 tree shaking 由 rendererMinifyPlugin 并行完成；这里必须关掉
                // vite 自带的串行 minify，否则 650 个 chunk 会被逐个压两遍。
                minify: false,
                cssMinify: isProd,
                // target 交给插件里的 es2022；设成 esnext 让 vite 跳过 renderChunk 里的
                // esbuild 转译（否则又是一轮串行的全量 chunk transform）
                target: 'esnext',
                // CSS 代码分割，避免单个巨大 CSS 文件阻塞渲染
                cssCodeSplit: true,
                rollupOptions: {
                    input: pickEntries(RENDERER_ENTRIES, 'renderer'),
                    onwarn(warning, warn) {
                        // 忽略 Tailwind CSS 的 sourcemap 警告
                        if (warning.message?.includes('@tailwindcss/vite')) {
                            return;
                        }
                        // 忽略 node_modules 中 "use client" 指令（React 组件库 RSC 标记）警告
                        if (warning.code === 'MODULE_LEVEL_DIRECTIVE') {
                            return;
                        }
                        warn(warning);
                    }
                }
            }
        }
    };

    /**
     * 单独构建 office 三个预构建大包（只在 OPENDESK_VITE_TARGET=office-main 时使用）。
     * 产物写入 node_modules/.cache/opendesk-office-main，之后 main 构建把它们外置。
     * 与 mainConfig 的差异：
     *   - 插件换成干净的 parallelMinify：mainMinifyPlugin 与 officePrebuiltPlugin 都是
     *     给宿主 main 图用的，这里一旦带上就会把外置逻辑套到自己身上；
     *   - 去掉 openDeskOfficeMainBuildPlugin：它 emit 的 ironcalc wasm / pdfjs 资产是
     *     宿主级的，主构建自己还会 emit 一次，这里再产出会让外置插件搬重复文件；
     *   - output 覆盖成固定 chunks/<name>.js（不带 hash），让外置插件的相对路径可以算死；
     *     manualChunks 也随之失效，三个入口各自独立成 chunk 本来就是这里要的效果。
     */
    const officeMainConfig: NonNullable<UserConfig['main']> = {
        ...mainConfig,
        plugins: [tailwindcss(), parallelMinify({ enabled: isProd })],
        build: {
            ...mainConfig.build,
            outDir: process.env.OPENDESK_OFFICE_OUT_DIR ?? 'node_modules/.cache/opendesk-office-main',
            emptyOutDir: true,
            rollupOptions: {
                input: OFFICE_MAIN_ENTRIES,
                // 三个大包之间互不引用，各自独立成 chunk；office 内部 vendor 代码一律打进 chunk
                output: {
                    format: 'es',
                    entryFileNames: 'chunks/[name].js',
                    chunkFileNames: 'chunks/[name]-[hash].js',
                    // ?asset 导入的隐式资产（harfbuzz wasm）落这里，主构建会连同 chunks 一起搬走
                    assetFileNames: 'assets/[name]-[hash][extname]'
                },
                onwarn(warning, warn) {
                    // office vendor 代码里带大量无害警告（"use client"、循环依赖、无法解析的注释），
                    // 这段子构建只搬运第三方预构建产物，不做宿主级别的严格校验
                    const ignorable = new Set([
                        'CIRCULAR_DEPENDENCY',
                        'MODULE_LEVEL_DIRECTIVE',
                        'THIS_IS_UNDEFINED',
                        'UNUSED_EXTERNAL_IMPORT',
                        'EVAL',
                        'SOURCEMAP_BROKEN',
                        'NAMESPACE_CONFLICT',
                        'MIXED_EXPORTS',
                        'EMPTY_BUNDLE',
                        'PLUGIN_WARNING'
                    ]);
                    if (warning.code === undefined || !ignorable.has(warning.code)) warn(warning);
                }
            }
        }
    };

    // 并行构建入口：scripts/build-electron.cjs 用 OPENDESK_VITE_TARGET / OPENDESK_VITE_GROUP
    // 启动多个 electron-vite 进程，各自只构建自己那部分（rollup 单线程，多进程才能吃满多核）。
    // 未设置这些变量时行为不变，仍是 main → preload → renderer 顺序构建。
    const target = process.env.OPENDESK_VITE_TARGET;
    if (target === 'main') return { main: config.main, preload: config.preload };
    if (target === 'renderer') return { renderer: config.renderer };
    if (target === 'office-main') return { main: officeMainConfig };
    return config;
});
