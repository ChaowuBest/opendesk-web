import { jest } from '@jest/globals';
import glob from 'fast-glob';
import { access, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer, type ViteDevServer } from 'vite';

/**
 * Word / Slides / Sheets 三个编辑器都靠 React 起界面，而 Word 渲染器被 office 包排除在
 * 依赖预打包之外（它内部有 `pdf.worker.min.mjs?url`，预打包会把说明符留成裸 ?url）。
 * 于是 Word 的 React 只能由 optimizeDeps 的扫描结果提供，一旦扫描失效，编辑器就退化成
 * 直接加载 node_modules 里的 React 源码 —— 那里没有 default/具名导出，启动即崩，
 * 界面停在「正在加载编辑器…」。
 *
 * 这里直接拿仓库真实的 electron.vite.config.ts 起一个 Vite 服务，检查三个入口拿到的
 * React 说明符。不用 electron-vite 的 resolveConfig：它会把配置交给 tsx 动态加载，
 * 而 @tailwindcss/node 依赖 Jest 不支持的 module.registerHooks。
 *
 * 本用例属于轻集成测试（真实起 Vite dev server + HTTP 请求）。之所以没有按
 * AGENTS.md 的惯例放进 src/tests/ut/node/，是因为它要复用 Jest 的 ESM 与
 * unstable_mockModule 能力来替换 @tailwindcss/vite；node:test 下没有等价机制。
 */

const root = process.cwd();

jest.unstable_mockModule('@tailwindcss/vite', () => ({
    default: () => ({ name: 'mock-tailwindcss', configResolved() {} })
}));

// electron.vite.config.ts 用 __dirname 拼 entry 路径，ESM 测试环境下没有这个绑定
(globalThis as Record<string, unknown>).__dirname = root;

const OFFICE_PACKAGE = path.resolve(root, 'node_modules', '@bitclub.ai', 'opendesk-office');
const OFFICE_VENDOR = path.join(OFFICE_PACKAGE, 'dist', 'vendor');

/** 三个编辑器的渲染入口，与 office 包各 bootstrap 子路径一一对应 */
const EDITOR_ENTRIES = [
    ['Word', 'apps/docs/src/renderer/main.tsx'],
    ['Slides', 'apps/slides/src/renderer/main.tsx'],
    ['Sheets', 'apps/sheets/src/renderer/main.tsx']
] as const;

/** Word 渲染器里发起 PDF worker 资产导入的文件 */
const WORD_FILE_ACTIONS = 'apps/docs/src/renderer/file-actions.ts';

/**
 * 被 exclude 的 Word 子树里唯一直接引用裸 `react-dom` 的文件（用 createPortal）。
 *
 * 三个入口的 main.tsx 走的是 `react-dom/client`，所以只断入口查不出裸 `react-dom`
 * 有没有进预打包。这里补一条：一旦 optimizeDeps.include 漏掉 `react-dom`，
 * 这个文件会退化成 /node_modules/react-dom/index.js 的源码路径，和入口用的
 * 预打包版本变成两个 React 实例，createPortal 会直接报错。
 */
const WORD_REACT_DOM_USER = 'apps/docs/src/renderer/components/Ribbon.tsx';

async function loadRendererConfig(): Promise<Record<string, unknown>> {
    const configModule = await import(path.resolve(root, 'electron.vite.config.ts'));
    const factory = (configModule as unknown as { default: unknown }).default;
    const resolved = await (factory as (env: { mode: string; command: string }) => Promise<Record<string, unknown>>)({
        mode: 'development',
        command: 'serve'
    });
    return resolved.renderer as Record<string, unknown>;
}

/** 请求一个 URL 并返回文本，非 200 直接让测试失败 */
async function fetchText(origin: string, resource: string): Promise<string> {
    const url = new URL(resource, origin);
    if (url.origin !== origin) throw new Error(`refusing to fetch outside the dev server: ${url.href}`);
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    const body = await response.text();
    if (response.status !== 200) {
        throw new Error(`${url.pathname}${url.search} -> ${response.status}: ${body.slice(0, 400)}`);
    }
    return body;
}

/** 把 office 包里相对 vendor 根的路径转成 dev server 的 /@fs URL */
function vendorUrl(relativePath: string): string {
    return '/@fs/' + path.join(OFFICE_VENDOR, relativePath).replaceAll(path.sep, '/');
}

/** 直接请求入口模块，收集它引用的 React 说明符 */
async function reactSpecifiers(origin: string, entryPath: string): Promise<string[]> {
    const body = await fetchText(origin, vendorUrl(entryPath));
    return [...body.matchAll(/["']([^"']*(?:\/node_modules\/react|\/deps\/react)[^"']*)["']/g)].map(
        (match) => match[1]
    );
}

describe('Office 编辑器的 React 依赖预打包', () => {
    let server: ViteDevServer;
    let origin: string;
    let cacheDir: string;

    beforeAll(async () => {
        // office 包升级后 vendor 布局可能变化，先给出比「React 说明符没匹配上」更明确的失败
        const missing: string[] = [];
        for (const relativePath of [
            ...EDITOR_ENTRIES.map(([, entryPath]) => entryPath),
            WORD_FILE_ACTIONS,
            WORD_REACT_DOM_USER
        ]) {
            const absolute = path.join(OFFICE_VENDOR, relativePath);
            await access(absolute).catch(() => missing.push(absolute));
        }
        if (missing.length > 0) {
            throw new Error(
                `@bitclub.ai/opendesk-office 的 vendor 布局与本用例的期望不符，未找到：\n${missing.join('\n')}\n` +
                    '如果该包升级后调整了目录结构，请同步更新本用例的 EDITOR_ENTRIES / WORD_FILE_ACTIONS / WORD_REACT_DOM_USER。'
            );
        }

        const renderer = await loadRendererConfig();
        cacheDir = await mkdtemp(path.join(os.tmpdir(), 'opendesk-office-deps-'));
        server = await createServer({
            root,
            cacheDir,
            // 只取依赖解析相关配置：tailwind/minify 等插件与本次断言无关，且加载成本很高
            optimizeDeps: renderer.optimizeDeps as Record<string, unknown>,
            resolve: renderer.resolve as Record<string, unknown>,
            esbuild: renderer.esbuild as Record<string, unknown> | undefined,
            server: {
                // office 包在 renderer 配置里给了 server.fs.allow（把 office 包根与 harfbuzz
                // 运行目录列进允许清单）。这里必须继承而不是直接覆盖，否则一旦 vendor 落到
                // Vite 默认 workspace 根之外，用例会因为 403 而和真实 dev server 行为不一致。
                ...(renderer.server as Record<string, unknown> | undefined),
                // 只转换用例实际请求的模块，避免后台预加载 CSS 时触发 Jest 不支持的 PostCSS 加载钩子。
                preTransformRequests: false,
                host: '127.0.0.1',
                // 不能写 port: 0：Vite 用 `port ?? DEFAULT_DEV_PORT` 兜底，而 0 是 falsy，
                // 会退回默认的 5173；再叠加 strictPort 就变成并行测试必然端口冲突。
                // 交给 Vite 自己找空闲端口即可。
                strictPort: false
            }
        });
        await server.listen();
        const address = server.httpServer?.address();
        if (!address || typeof address !== 'object') throw new Error('Vite dev server did not expose a port');
        origin = `http://127.0.0.1:${address.port}`;
    }, 240_000);

    afterAll(async () => {
        if (server) {
            // 必须先等请求空闲再 close：server.close() 会 await environment.close()，
            // 而 client 环境的 depsOptimizer 在仍有 warmup / 预打包请求在飞行时会一直
            // 等下去（实测直接 close 挂死超过 120s，先 waitForRequestsIdle 后 232ms 返回）。
            // 这不是 Jest ESM 特有的问题，用 server.close() 即可，无需手工拆 watcher/ws。
            await server.waitForRequestsIdle();
            await server.close();
        }
        if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
    }, 120_000);

    it.each(EDITOR_ENTRIES)(
        '%s 编辑器从预打包产物里取 React',
        async (_name, entryPath) => {
            const specifiers = await reactSpecifiers(origin, entryPath);

            expect(specifiers.length).toBeGreaterThan(0);
            // 退化成源码路径时编辑器会缺 default/具名导出，启动即崩
            expect(specifiers.filter((specifier) => specifier.includes('/node_modules/'))).toEqual([]);
        },
        240_000
    );

    it('scan 入口能按 Vite 的 glob 语义匹配到真实文件', async () => {
        const renderer = await loadRendererConfig();
        const entries = (renderer.optimizeDeps as { entries?: unknown }).entries;
        expect(Array.isArray(entries)).toBe(true);
        const patterns = entries as string[];
        expect(patterns.length).toBeGreaterThan(0);

        // 关键不是「配置里有没有反斜杠」，而是这些 pattern 作为 glob 能否命中文件：
        // Vite 用 fast-glob 展开 entries，Windows 反斜杠会被当转义符，整段扫描直接空转。
        // 实测反斜杠写法匹配 0 个文件、正斜杠写法能命中，所以这里断言真实命中结果。
        const matched = await glob(patterns, { absolute: true, onlyFiles: true });

        // fast-glob 统一返回正斜杠，比较前也归一化一次，避免 Windows 上分隔符不一致
        const normalized = matched.map((item) => item.replaceAll('\\', '/'));
        expect(normalized.length).toBeGreaterThan(0);
        // Word 的扫描入口必须真的被扫到：它的 React 全靠这次扫描兜住
        expect(normalized).toContain(
            path.join(OFFICE_VENDOR, 'apps', 'docs', 'src', 'renderer', 'main.tsx').replaceAll(path.sep, '/')
        );
    }, 120_000);

    it('Word 子树里的裸 react-dom 也走预打包产物', async () => {
        // 三个入口只查得出 react-dom/client；裸 react-dom 只有被 exclude 的 Word 子树在用，
        // optimizeDeps.include 一旦漏掉它，这里会退化成 /node_modules/react-dom/index.js。
        const body = await fetchText(origin, vendorUrl(WORD_REACT_DOM_USER));
        const specifier = [...body.matchAll(/["']([^"']*react-dom[^"']*)["']/g)]
            .map((match) => match[1])
            .find((item) => !item.includes('react-dom/client'));

        expect(specifier).toBeDefined();
        expect(specifier).not.toContain('/node_modules/');
    }, 120_000);

    it('Word 渲染器保持源码转译，不被卷进预打包', async () => {
        // word-renderer 之所以留在 exclude 里，是因为它内部有
        // `pdf.worker.min.mjs?url`：被预打包后这个说明符会变成解析不了的裸 ?url，
        // import-analysis 报错，docx 就停在加载中。
        // 判别点看入口模块自己被改写成了什么：
        //   源码转译 → /node_modules/@bitclub.ai/opendesk-office/src/word-renderer.ts
        //   被预打包 → <cacheDir>/deps/@bitclub__ai_opendesk-office_word-renderer.js
        // 只看源码文本里有没有 ?url 是不够的：那条链路在两种配置下都能取到，
        // 真正的差别在渲染器本身怎么被解析。
        const entry = await fetchText(origin, '/src/renderer/wordEditorEntry.ts');
        const specifier = entry.match(/["']([^"']*word-renderer[^"']*)["']/)?.[1];

        expect(specifier).toBeDefined();
        expect(specifier).toContain('/node_modules/@bitclub.ai/opendesk-office/src/word-renderer.ts');
        expect(specifier).not.toContain('/deps/');
    }, 120_000);

    it('Word 的 PDF worker 能通过 Vite 资产 URL 取到', async () => {
        // 上面那条守的是「不能被预打包」，这条守「源码转译下 ?url 真的还能用」：
        // 两者一起才说明 pdf.worker.min.mjs?url 这条链路是通的。
        const actions = await fetchText(origin, vendorUrl(WORD_FILE_ACTIONS));

        const workerModuleSpecifier = actions.match(/["']([^"']+\/pdf\.worker\.min\.mjs\?url[^"']*)["']/)?.[1];
        expect(workerModuleSpecifier).toBeDefined();

        const workerModule = await fetchText(origin, workerModuleSpecifier!);
        const workerUrl = workerModule.match(/export default\s+(".*?")[;\n]/)?.[1];
        expect(workerUrl).toBeDefined();

        // 资产本身要真能取到，并且是 pdf.js 的 worker 实现
        expect(await fetchText(origin, JSON.parse(workerUrl!))).toMatch(/WorkerMessageHandler/);
    }, 120_000);
});
