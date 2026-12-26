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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainThread } from 'node:worker_threads';
import { setPlatform } from '../platforms/base.js';
import { PlatformOptions } from '../platforms/factory.js';
import { WebPlatform } from '../platforms/web.js';
import type { ServerChannel } from '../utils/channel.js';
import type { AskUserProvider, ExitPlanModeProvider } from './aikernel/interaction/contracts.js';
import type { PermissionPromptProvider } from './aikernel/security/permission.js';
import { createWebServer, type WebServer, type WebServerOptions } from './server/web/server.js';
import { reloadLoggerFileTransport, useConsoleTransport } from './utils/logger.js';
import { Setting, getOpendeskDirectory, setCustomOpendeskDirectory } from './utils/setting.js';

export interface WebMainOptions extends WebServerOptions {
    workspace?: string;
    configDirectory?: string;
    initRuntime?: boolean;
    getWorkerPath?: () => string;
    permissionPromptProvider?: PermissionPromptProvider;
    askUserProvider?: AskUserProvider;
    exitPlanModeProvider?: ExitPlanModeProvider;
    registerHandlers?: (channel: ServerChannel) => void | Promise<void>;
}

export interface WebApplicationHandle {
    readonly server: WebServer;
    readonly platform: WebPlatform;
    stop(): Promise<void>;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const DEFAULT_PILOT_HTML_PATH = fileURLToPath(new URL('../renderer/web_index.html', import.meta.url));
const DEFAULT_STATIC_DIR = fileURLToPath(new URL('../../dist/renderer', import.meta.url));
const DEFAULT_PAGES: Readonly<Record<string, string>> = {
    '/': DEFAULT_PILOT_HTML_PATH
};

/**
 * 静态目录里需要登记成 pages 路由的页面。
 *
 * 为什么要显式登记而不是交给 serveStatic 直出：只有 pages 路由会注入 opendesk-ws-path meta，
 * renderer 的 Web bridge 以该 meta 为唯一凭据，直出的 HTML 会变成一个没有任何 API 的空壳。
 * 别名（/logs、/application）对应 renderer 侧的 window.open 用法，同名 .html 路由对应 iframe
 * 内部的相对引用。注意 /application 与应用 iframe 内容页 /application.html 是两个不同文件：
 * 前者是独立应用窗口壳，内部再嵌 application.html。
 */
const STATIC_PAGE_ENTRIES: ReadonlyArray<readonly [string, string]> = [
    ['/logs', 'logview_window.html'],
    ['/logview_window.html', 'logview_window.html'],
    ['/application', 'application_window.html'],
    ['/application_window.html', 'application_window.html'],
    ['/application.html', 'application.html']
];

function createDefaultPermissionPromptProvider(): PermissionPromptProvider {
    return {
        prompt: async () => ({
            decision: 'deny',
            rememberScope: 'none',
            denyReason: 'no_prompt_provider'
        })
    };
}

function createDefaultAskUserProvider(): AskUserProvider {
    return {
        prompt: async () => ({
            answers: {},
            cancelled: true
        })
    };
}

function createDefaultExitPlanModeProvider(): ExitPlanModeProvider {
    return {
        promptAndSwitch: async () => ({
            action: 'continue-editing'
        })
    };
}

function parsePortValue(raw: string, source: string): number {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
        throw new RangeError(`Invalid web server port from ${source}: "${raw}"`);
    }
    const port = Number.parseInt(trimmed, 10);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new RangeError(`Web server port out of range from ${source}: ${port}`);
    }
    return port;
}

function parseCorsOrigins(raw: string): string[] {
    return raw
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean);
}

function parsePageEntry(raw: string, source: string): [string, string] {
    const eqIndex = raw.indexOf('=');
    if (eqIndex <= 0) {
        throw new Error(`Invalid page mapping from ${source}: "${raw}" (expected route=filePath)`);
    }
    const route = raw.slice(0, eqIndex).trim();
    const filePath = raw.slice(eqIndex + 1).trim();
    if (!route || !filePath) {
        throw new Error(`Invalid page mapping from ${source}: "${raw}" (expected route=filePath)`);
    }
    return [route, filePath];
}

function resolveInitialPages(pages?: WebServerOptions['pages'], staticDir?: string): Map<string, string> {
    const resolvedStaticDir = staticDir ? path.resolve(staticDir) : undefined;
    const builtIndexHtml = resolvedStaticDir ? path.join(resolvedStaticDir, 'index.html') : undefined;
    const hasBuiltIndex = builtIndexHtml !== undefined && fs.existsSync(builtIndexHtml);
    const merged = new Map<string, string>(
        hasBuiltIndex
            ? [
                  ['/', builtIndexHtml],
                  ['/pilot', DEFAULT_PILOT_HTML_PATH]
              ]
            : Object.entries(DEFAULT_PAGES)
    );
    if (resolvedStaticDir) {
        for (const [route, fileName] of STATIC_PAGE_ENTRIES) {
            const filePath = path.join(resolvedStaticDir, fileName);
            if (fs.existsSync(filePath)) {
                merged.set(route, filePath);
            }
        }
    }
    if (!pages) return merged;
    const entries = pages instanceof Map ? pages.entries() : Object.entries(pages);
    for (const [route, filePath] of entries) {
        if (filePath.trim().length > 0) {
            merged.set(route, filePath);
        }
    }
    return merged;
}

export function parseWebMainArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): WebMainOptions {
    const options: WebMainOptions = {};
    let parsedPages: Map<string, string> | undefined;

    if (env.OPENDESK_WEB_HOST) options.hostname = env.OPENDESK_WEB_HOST;
    if (env.OPENDESK_WEB_PORT) options.port = parsePortValue(env.OPENDESK_WEB_PORT, 'OPENDESK_WEB_PORT');
    if (env.OPENDESK_WEB_WS_PATH) options.wsPath = env.OPENDESK_WEB_WS_PATH;
    if (env.OPENDESK_WEB_WORKSPACE) options.workspace = env.OPENDESK_WEB_WORKSPACE;
    if (env.OPENDESK_WEB_CONFIG_DIR) options.configDirectory = env.OPENDESK_WEB_CONFIG_DIR;
    if (env.OPENDESK_WEB_CORS) options.corsOrigins = parseCorsOrigins(env.OPENDESK_WEB_CORS);
    if (env.OPENDESK_WEB_STATIC_DIR) options.staticDir = env.OPENDESK_WEB_STATIC_DIR;
    if (env.OPENDESK_WEB_TOKEN?.trim()) options.accessToken = env.OPENDESK_WEB_TOKEN.trim();
    if (env.OPENDESK_WEB_PAGES) {
        parsedPages = new Map<string, string>();
        for (const item of env.OPENDESK_WEB_PAGES.split(',')) {
            const trimmed = item.trim();
            if (!trimmed) continue;
            const [route, filePath] = parsePageEntry(trimmed, 'OPENDESK_WEB_PAGES');
            parsedPages.set(route, filePath);
        }
    }

    const readValue = (index: number, flag: string, inlineValue?: string): { value: string; nextIndex: number } => {
        if (inlineValue !== undefined) {
            return { value: inlineValue, nextIndex: index };
        }
        const next = argv[index + 1];
        if (next === undefined) {
            throw new Error(`Missing value for ${flag}`);
        }
        return { value: next, nextIndex: index + 1 };
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const eqIndex = arg.indexOf('=');
        const flag = eqIndex >= 0 ? arg.slice(0, eqIndex) : arg;
        const inlineValue = eqIndex >= 0 ? arg.slice(eqIndex + 1) : undefined;

        switch (flag) {
            case '--hostname':
            case '--host': {
                const { value, nextIndex } = readValue(i, flag, inlineValue);
                options.hostname = value;
                i = nextIndex;
                break;
            }
            case '--port': {
                const { value, nextIndex } = readValue(i, flag, inlineValue);
                options.port = parsePortValue(value, flag);
                i = nextIndex;
                break;
            }
            case '--ws-path': {
                const { value, nextIndex } = readValue(i, flag, inlineValue);
                options.wsPath = value;
                i = nextIndex;
                break;
            }
            case '--workspace': {
                const { value, nextIndex } = readValue(i, flag, inlineValue);
                options.workspace = value;
                i = nextIndex;
                break;
            }
            case '--config-directory': {
                const { value, nextIndex } = readValue(i, flag, inlineValue);
                options.configDirectory = value;
                i = nextIndex;
                break;
            }
            case '--cors': {
                const { value, nextIndex } = readValue(i, flag, inlineValue);
                options.corsOrigins = parseCorsOrigins(value);
                i = nextIndex;
                break;
            }
            case '--page': {
                const { value, nextIndex } = readValue(i, flag, inlineValue);
                const [route, filePath] = parsePageEntry(value, flag);
                parsedPages ??= new Map<string, string>();
                parsedPages.set(route, filePath);
                i = nextIndex;
                break;
            }
            case '--static-dir': {
                const { value, nextIndex } = readValue(i, flag, inlineValue);
                options.staticDir = value;
                i = nextIndex;
                break;
            }
            case '--token': {
                const { value, nextIndex } = readValue(i, flag, inlineValue);
                options.accessToken = value.trim() || undefined;
                i = nextIndex;
                break;
            }
            default:
                break;
        }
    }

    if (parsedPages) {
        options.pages = parsedPages;
    }

    return options;
}

async function initializeWebRuntime(
    getWorkspace: () => string,
    getPermissionPromptProvider: () => PermissionPromptProvider,
    onAgentGateEvent: (channel: string, payload: object) => void
): Promise<() => Promise<void>> {
    const [{ createKernelRuntime }, { ApplicationRegistry }] = await Promise.all([
        import('./runtime/index.js'),
        import('./applications/registry.js')
    ]);

    const kernelRuntime = createKernelRuntime({
        serverMode: true,
        getWorkspace,
        getPermissionPromptProvider,
        onAgentGateEvent
    });

    kernelRuntime.prepareCore();
    kernelRuntime.initState();
    await kernelRuntime.initPluginsAndHooks();
    await kernelRuntime.startWorkerAndAgents({ awaitSkillServers: true });
    await ApplicationRegistry.ensureFullyLoaded();
    await kernelRuntime.installBundledSkills();
    kernelRuntime.migrateWorkspaceSettingsOnStartup();
    kernelRuntime.runMaintenanceTasks();

    return () => kernelRuntime.shutdown();
}

export async function startWebApplication(options: WebMainOptions = {}): Promise<WebApplicationHandle> {
    if (options.configDirectory) {
        setCustomOpendeskDirectory(options.configDirectory);
        reloadLoggerFileTransport();
    }

    const effectiveStaticDir =
        options.staticDir ?? (fs.existsSync(DEFAULT_STATIC_DIR) ? DEFAULT_STATIC_DIR : undefined);
    const server = createWebServer({
        hostname: options.hostname,
        port: options.port,
        wsPath: options.wsPath,
        corsOrigins: options.corsOrigins,
        authenticateUpgrade: options.authenticateUpgrade,
        accessToken: options.accessToken,
        staticDir: effectiveStaticDir,
        pages: resolveInitialPages(options.pages, effectiveStaticDir)
    });

    const resetBoundChannel = () => {
        if (PlatformOptions.webSocketServer === server.wss) {
            PlatformOptions.resetServerChannel();
        }
    };

    PlatformOptions.webSocketServer = server.wss;
    PlatformOptions.setServerChannel(server.channel);

    let platform: WebPlatform;
    let disposeRuntime: (() => Promise<void>) | undefined;
    let disposeCoreHandlers: (() => void) | undefined;
    let disposeInteractionRuntime: (() => void) | undefined;

    try {
        let activePermissionPromptProvider = options.permissionPromptProvider;
        let activeAskUserProvider = options.askUserProvider;
        let activeExitPlanModeProvider = options.exitPlanModeProvider;
        let createTaskInteractionProviders: WebPlatform['options']['createTaskInteractionProviders'];

        let webHandlersModule: typeof import('./handlers/web/index.js') | undefined;
        if (options.initRuntime) {
            webHandlersModule = await import('./handlers/web/index.js');
            const interactionRuntime = webHandlersModule.createWebInteractionRuntime(server.channel);
            disposeInteractionRuntime = () => interactionRuntime.dispose();

            activePermissionPromptProvider ??= interactionRuntime.permissionPromptProvider;
            activeAskUserProvider ??= interactionRuntime.askUserProvider;
            activeExitPlanModeProvider ??= interactionRuntime.exitPlanModeProvider;
            createTaskInteractionProviders = (taskId: string) => {
                const scoped = interactionRuntime.forTask(taskId);
                return {
                    askUserProvider: options.askUserProvider ?? scoped.askUserProvider,
                    exitPlanModeProvider: options.exitPlanModeProvider ?? scoped.exitPlanModeProvider
                };
            };
        }

        const resolvedPermissionPromptProvider =
            activePermissionPromptProvider ?? createDefaultPermissionPromptProvider();
        platform = new WebPlatform({
            getEffectiveWorkspace: () => options.workspace ?? Setting.getInstance().getEffectiveWorkspace(),
            permissionPromptProvider: resolvedPermissionPromptProvider,
            askUserProvider: activeAskUserProvider ?? createDefaultAskUserProvider(),
            exitPlanModeProvider: activeExitPlanModeProvider ?? createDefaultExitPlanModeProvider(),
            createTaskInteractionProviders,
            getWorkerPath: options.getWorkerPath
        });
        setPlatform(platform);

        if (webHandlersModule) {
            let serverActive = true;
            const disposeWebRuntime = await initializeWebRuntime(
                () => platform.getEffectiveWorkspace(),
                () => resolvedPermissionPromptProvider,
                (channelName, payload) => {
                    if (!serverActive) return;
                    try {
                        server.channel.broadcast(channelName, payload);
                    } catch {
                        // channel already disposed
                    }
                }
            );
            disposeRuntime = async () => {
                serverActive = false;
                await disposeWebRuntime();
            };
            webHandlersModule.registerWebUploadRoutes(server.app, {
                getUploadDir: () => path.join(getOpendeskDirectory(), 'web-uploads'),
                corsOrigins: options.corsOrigins
            });
            disposeCoreHandlers = webHandlersModule.registerWebHandlers(server.channel, {
                getPermissionPromptProvider: () => resolvedPermissionPromptProvider,
                getWorkspace: () => platform.getEffectiveWorkspace()
            });
        }
        await options.registerHandlers?.(server.channel);
        await server.start();
    } catch (error) {
        try {
            disposeInteractionRuntime?.();
        } catch {
            // best-effort interaction cleanup
        }
        try {
            disposeCoreHandlers?.();
        } catch {
            // best-effort handler dispose
        }
        try {
            await server.stop();
        } catch {
            // best-effort rollback
        }
        try {
            await disposeRuntime?.();
        } catch {
            // best-effort runtime cleanup
        }
        resetBoundChannel();
        throw error;
    }

    let stopPromise: Promise<void> | undefined;
    return {
        server,
        platform,
        stop(): Promise<void> {
            if (stopPromise) return stopPromise;
            stopPromise = (async () => {
                try {
                    disposeInteractionRuntime?.();
                    disposeCoreHandlers?.();
                    await server.stop();
                } finally {
                    try {
                        await disposeRuntime?.();
                    } finally {
                        resetBoundChannel();
                    }
                }
            })();
            return stopPromise;
        }
    };
}

function isDirectEntrypoint(): boolean {
    const entry = process.argv[1];
    if (!entry) return false;
    try {
        return pathToFileURL(fs.realpathSync(entry)).href === import.meta.url;
    } catch {
        return false;
    }
}

async function runDirectEntrypoint(): Promise<void> {
    if (!isMainThread) {
        const [{ WorkerPlatform }, { initAgentGateHook }, { initializeHarnesses }, { initializeAppWorkers }] =
            await Promise.all([
                import('../platforms/worker.js'),
                import('./applications/agentgate/hook.js'),
                import('./aikernel/harnesses/index.js'),
                import('./applications/worker.js')
            ]);
        setPlatform(new WorkerPlatform());
        initAgentGateHook();
        initializeHarnesses();
        initializeAppWorkers();
        return;
    }

    useConsoleTransport();
    const options = parseWebMainArgs(process.argv.slice(2), process.env);
    const handle = await startWebApplication({ ...options, initRuntime: true });

    const rootPagePath = handle.server.pages.get('/');
    if (rootPagePath && path.basename(rootPagePath) === 'web_index.html') {
        console.log(
            '[web-main] Built dist/renderer/index.html not found; serving pilot web_index.html at / (run "npm run build" for full UI)'
        );
    }
    if (
        !LOOPBACK_HOSTS.has(handle.server.hostname.toLowerCase()) &&
        !options.authenticateUpgrade &&
        !options.accessToken
    ) {
        console.warn(
            `[web-main] Warning: listening on non-loopback host "${handle.server.hostname}" without authenticateUpgrade configured (set OPENDESK_WEB_TOKEN or --token)`
        );
    }
    console.log(`[web-main] HTTP server listening on ${handle.server.url.href}`);
    console.log(`[web-main] WebSocket channel listening on ${handle.server.wsUrl.href}`);

    let shuttingDown = false;
    const shutdown = () => {
        if (shuttingDown) return;
        shuttingDown = true;
        void handle.stop().finally(() => process.exit(0));
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

if (isDirectEntrypoint()) {
    void runDirectEntrypoint().catch((error) => {
        const message = error instanceof Error ? error.stack || error.message : String(error);
        console.error(`[web-main] Failed to start web server: ${message}`);
        process.exit(1);
    });
}
