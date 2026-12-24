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
 * capsule 运行组件托管与 `/manage` 管理接口代理。
 *
 * 启动顺序：确认二进制（缺失则下载到 ~/.modelcapsule/capsule）→ 拉起
 * `capsule serve --port <固定端口>` → 通过 `/manage/*` 与 `/v1/models` 提供服务。
 * 服务由主进程持有，应用退出时通过 beforeExit 优雅终止。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Readable } from 'node:stream';
import { spawn, type ChildProcess } from 'node:child_process';
import { getPlatform } from '../../../platforms/base.js';
import { logger } from '../../utils/logger.js';
import { toErrorMessage } from '../../../common/utils/error.js';
import { isNewerVersion } from '../../utils/version.js';
import { t } from './locale/index.js';

/** capsule 二进制下载地址（版本或路径变化时只改这里） */
export const CAPSULE_BINARY_URL = 'https://gitcode.com/OpenDesk-Community/modelcapsule/releases/download/0.1.0/capsule';

/** capsule serve 监听端口：固定使用一个不常用的本机端口，避免与常见服务冲突 */
export const CAPSULE_SERVE_PORT = 18765;

/** 本地 OpenAI 兼容服务固定的 API Key（同时用于 capsule serve 鉴权与模型供应商配置） */
export const CAPSULE_API_KEY = 'sk-1234';

const CAPSULE_HOME_DIR_NAME = '.modelcapsule';
const CAPSULE_BINARY_NAME = 'capsule';
const HEALTH_CHECK_TIMEOUT_MS = 1500;
const DEFAULT_READY_TIMEOUT_MS = 30_000;
const DEFAULT_HEALTH_POLL_INTERVAL_MS = 250;
const STOP_GRACE_TIMEOUT_MS = 8_000;
const STATS_REQUEST_TIMEOUT_MS = 5_000;

export type CapsuleFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type CapsuleSpawn = (
    command: string,
    args: readonly string[],
    options: {
        stdio: ['ignore', 'pipe', 'pipe'];
        windowsHide: boolean;
        env: NodeJS.ProcessEnv;
    }
) => ChildProcess;

export type CapsuleServiceStatus = 'idle' | 'downloading' | 'starting' | 'ready' | 'error';

export interface CapsuleServiceState {
    status: CapsuleServiceStatus;
    port: number;
    binaryPath: string;
    error?: string;
}

export interface CapsuleCatalogItem {
    id?: unknown;
    name?: unknown;
    version?: unknown;
    type?: unknown;
    description?: unknown;
    icon?: unknown;
    tags?: unknown;
    size?: unknown;
    weight_bytes?: unknown;
    [key: string]: unknown;
}

export interface CapsuleInstalledModel {
    id?: unknown;
    name?: unknown;
    type?: unknown;
    description?: unknown;
    icon?: unknown;
    tags?: unknown;
    state?: unknown;
    [key: string]: unknown;
}

export interface ModelCapsuleCard {
    id: string;
    name: string;
    /** 仓库最新版本；仅本机已安装时退化为本地版本 */
    version?: string;
    /** 本机已安装版本（服务端 /v1/models 上报）；未安装或旧服务端未上报时为空 */
    installedVersion?: string;
    /** 已安装且仓库最新版本更新时为 true */
    hasUpgrade?: boolean;
    type: string;
    description: string;
    icon?: string;
    tags: string[];
    size?: number;
    weightBytes?: number;
    installed: boolean;
    installedState?: string;
}

export interface CapsuleInstallEvent {
    id?: string;
    status?: string;
    phase?: string;
    bytes?: number;
    total?: number | null;
    version?: string;
    error?: string;
    warnings?: unknown;
    [key: string]: unknown;
}

export interface CapsuleUsageHourly {
    hour_start?: unknown;
    requests?: unknown;
}

export interface CapsuleServiceUsage {
    requests_total?: unknown;
    failures_total?: unknown;
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    total_tokens?: unknown;
    prefill_ms?: unknown;
    decode_ms?: unknown;
    timed_requests?: unknown;
    timed_prompt_tokens?: unknown;
    timed_completion_tokens?: unknown;
    hourly?: unknown;
}

export interface CapsuleModelStats {
    id?: unknown;
    type?: unknown;
    state?: unknown;
    rss_mb?: unknown;
    uptime_s?: unknown;
    inflight?: unknown;
    queued?: unknown;
    failure?: unknown;
    requests_total?: unknown;
    failures_total?: unknown;
    usage?: CapsuleServiceUsage;
}

export interface CapsuleServiceStats {
    uptime_s?: unknown;
    platform?: unknown;
    budget?: unknown;
    models?: unknown;
    events?: unknown;
    usage?: CapsuleServiceUsage;
    [key: string]: unknown;
}

export function getCapsuleBinaryPath(homeDir: string = os.homedir()): string {
    return path.join(homeDir, CAPSULE_HOME_DIR_NAME, CAPSULE_BINARY_NAME);
}

function ensureExecutable(binaryPath: string): void {
    try {
        fs.accessSync(binaryPath, fs.constants.X_OK);
    } catch {
        try {
            fs.chmodSync(binaryPath, 0o755);
        } catch {
            /* 权限修改失败时仍保留原文件，后续由 spawn 报出具体错误 */
        }
    }
}

/**
 * 确保 capsule 二进制位于目标路径：已存在则复用，不存在则下载并原子落盘。
 * 下载使用平台 fetch（继承代理配置）；落盘临时文件再 rename，避免半截文件被当成可用二进制。
 */
export async function ensureCapsuleBinary(options: {
    binaryPath: string;
    downloadUrl?: string;
    fetchImpl?: CapsuleFetch;
}): Promise<void> {
    const binaryPath = options.binaryPath;
    if (fs.existsSync(binaryPath)) {
        ensureExecutable(binaryPath);
        return;
    }
    fs.mkdirSync(path.dirname(binaryPath), { recursive: true });
    const downloadUrl = options.downloadUrl ?? CAPSULE_BINARY_URL;
    const fetchImpl: CapsuleFetch =
        options.fetchImpl ??
        ((input, init) => {
            return getPlatform().fetch(input, init);
        });
    const response = await fetchImpl(downloadUrl);
    if (!response.ok) {
        throw new Error(t('error.binaryDownloadFailed', { status: response.status }));
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0) {
        throw new Error(t('error.binaryDownloadEmpty'));
    }
    const tempPath = `${binaryPath}.download-${process.pid}`;
    try {
        fs.writeFileSync(tempPath, bytes, { mode: 0o755 });
        try {
            fs.chmodSync(tempPath, 0o755);
        } catch {
            /* Windows 等平台不支持 chmod，忽略 */
        }
        fs.renameSync(tempPath, binaryPath);
    } catch (error) {
        try {
            fs.rmSync(tempPath, { force: true });
        } catch {
            /* 清理 best-effort */
        }
        throw error;
    }
}

function str(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function num(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function tagsOf(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/**
 * 合并仓库支持的模型列表（/manage/search）和本机已安装列表（/v1/models）。
 * 仓库里查不到的已安装模型（如仓库离线、旧版本）也会保留在结果末尾。
 */
export function mergeModelCapsules(
    catalog: readonly CapsuleCatalogItem[],
    installed: readonly CapsuleInstalledModel[]
): ModelCapsuleCard[] {
    const installedById = new Map<string, CapsuleInstalledModel>();
    for (const item of installed) {
        const id = str(item.id);
        if (id) installedById.set(id, item);
    }
    const seen = new Set<string>();
    const cards: ModelCapsuleCard[] = [];
    for (const item of catalog) {
        const id = str(item.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const local = installedById.get(id);
        const version = str(item.version);
        const installedVersion = local ? str(local.version) : undefined;
        cards.push({
            id,
            name: str(item.name) ?? id,
            version,
            installedVersion,
            hasUpgrade: installedVersion !== undefined && isNewerVersion(version, installedVersion),
            type: str(item.type) ?? '',
            description: str(item.description) ?? '',
            icon: str(item.icon),
            tags: tagsOf(item.tags),
            size: num(item.size),
            weightBytes: num(item.weight_bytes),
            installed: local !== undefined,
            installedState: local ? str(local.state) : undefined
        });
    }
    for (const local of installed) {
        const id = str(local.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const localVersion = str(local.version);
        cards.push({
            id,
            name: str(local.name) ?? id,
            version: localVersion,
            installedVersion: localVersion,
            hasUpgrade: false,
            type: str(local.type) ?? '',
            description: str(local.description) ?? '',
            icon: str(local.icon),
            tags: tagsOf(local.tags),
            installed: true,
            installedState: str(local.state)
        });
    }
    return cards;
}

async function readCapsuleErrorMessage(response: Response): Promise<string> {
    try {
        const text = await response.text();
        if (!text) return '';
        try {
            const parsed = JSON.parse(text) as {
                error?: { message?: unknown };
                message?: unknown;
                detail?: unknown;
            };
            const message = parsed.error?.message ?? parsed.message ?? parsed.detail;
            if (typeof message === 'string' && message) return message;
        } catch {
            return text.length > 500 ? text.slice(0, 500) : text;
        }
    } catch {
        /* 读取响应体失败时退回状态码提示 */
    }
    return '';
}

function describeExit(code: number | null, signal: NodeJS.Signals | null): string {
    if (signal) return `signal ${signal}`;
    return `code ${code ?? 'unknown'}`;
}

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
    });
}

/**
 * 访问本机 capsule 服务的 HTTP 客户端（Node http.request），返回 Response 兼容对象。
 *
 * 不用全局 fetch：当前运行环境里 globalThis.fetch 可能走浏览器网络栈，会自动附加
 * Origin / Sec-Fetch-Site 等浏览器请求头，触发 capsule 的
 * “浏览器写操作需要 API Key” 防护（POST /manage/* 拒绝带这些头且未设 API Key 的请求）。
 * Node http.request 只发送显式指定的请求头，并且响应体保持流式（供 NDJSON 进度使用）。
 */
function nodeHttpFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
    return new Promise((resolve, reject) => {
        let url: URL;
        try {
            url = new URL(typeof input === 'string' ? input : input.toString());
        } catch (error) {
            reject(error);
            return;
        }
        const signal = init.signal;
        if (signal?.aborted) {
            reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
            return;
        }
        const headers: Record<string, string> = {};
        if (init.headers) {
            new Headers(init.headers).forEach((value, key) => {
                headers[key] = value;
            });
        }
        const request = http.request(
            {
                hostname: url.hostname,
                port: url.port ? Number(url.port) : 80,
                path: `${url.pathname}${url.search}`,
                method: (init.method ?? 'GET').toUpperCase(),
                headers
            },
            (response) => {
                try {
                    const responseHeaders = new Headers();
                    for (let i = 0; i < response.rawHeaders.length; i += 2) {
                        responseHeaders.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
                    }
                    const status = response.statusCode ?? 0;
                    const hasBody = status !== 204 && status !== 304 && status !== 101;
                    const body = hasBody ? (Readable.toWeb(response) as ReadableStream<Uint8Array>) : null;
                    resolve(
                        new Response(body, {
                            status,
                            statusText: response.statusMessage ?? '',
                            headers: responseHeaders
                        })
                    );
                } catch (error) {
                    reject(error);
                }
            }
        );
        const onAbort = () => {
            request.destroy(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        };
        if (signal) {
            signal.addEventListener('abort', onAbort, { once: true });
            request.once('close', () => signal.removeEventListener('abort', onAbort));
        }
        request.once('error', (error) => reject(error));
        request.end();
    });
}

export interface CapsuleServerOptions {
    binaryPath?: string;
    downloadUrl?: string;
    port?: number;
    apiKey?: string;
    /** 本地 HTTP 请求实现（默认 Node 全局 fetch），测试可注入 */
    fetchImpl?: CapsuleFetch;
    /** 二进制下载请求实现（默认平台 fetch，继承代理配置） */
    downloadFetchImpl?: CapsuleFetch;
    /** 子进程创建实现（默认 child_process.spawn），测试可注入 */
    spawnImpl?: CapsuleSpawn;
    onStateChange?: (state: CapsuleServiceState) => void;
    readyTimeoutMs?: number;
    healthPollIntervalMs?: number;
}

export class CapsuleServer {
    readonly binaryPath: string;
    readonly port: number;
    readonly apiKey: string;
    private readonly downloadUrl: string;
    private readonly fetchImpl: CapsuleFetch;
    private readonly downloadFetchImpl: CapsuleFetch;
    private readonly spawnImpl: CapsuleSpawn;
    private readonly onStateChange?: (state: CapsuleServiceState) => void;
    private readonly readyTimeoutMs: number;
    private readonly healthPollIntervalMs: number;
    private state: CapsuleServiceState;
    private startPromise: Promise<void> | null = null;
    private stopPromise: Promise<void> | null = null;
    private child: ChildProcess | null = null;
    private ownsChild = false;
    private stopping = false;
    private readonly baseUrl: string;

    constructor(options: CapsuleServerOptions = {}) {
        this.binaryPath = options.binaryPath ?? getCapsuleBinaryPath();
        this.port = options.port ?? CAPSULE_SERVE_PORT;
        this.apiKey = options.apiKey ?? CAPSULE_API_KEY;
        this.downloadUrl = options.downloadUrl ?? CAPSULE_BINARY_URL;
        this.fetchImpl = options.fetchImpl ?? nodeHttpFetch;
        this.downloadFetchImpl =
            options.downloadFetchImpl ??
            ((input, init) => {
                return getPlatform().fetch(input, init);
            });
        this.spawnImpl =
            options.spawnImpl ?? ((command, args, spawnOptions) => spawn(command, [...args], spawnOptions));
        this.onStateChange = options.onStateChange;
        this.readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
        this.healthPollIntervalMs = options.healthPollIntervalMs ?? DEFAULT_HEALTH_POLL_INTERVAL_MS;
        this.baseUrl = `http://127.0.0.1:${this.port}`;
        this.state = { status: 'idle', port: this.port, binaryPath: this.binaryPath };
    }

    getState(): CapsuleServiceState {
        return { ...this.state };
    }

    getOpenAiBaseUrl(): string {
        return `${this.baseUrl}/v1`;
    }

    private authHeaders(extra?: HeadersInit): Record<string, string> {
        const headers: Record<string, string> = { Authorization: `Bearer ${this.apiKey}` };
        if (extra) {
            new Headers(extra).forEach((value, key) => {
                headers[key] = value;
            });
        }
        return headers;
    }

    private setState(status: CapsuleServiceStatus, error?: string): void {
        this.state = {
            status,
            port: this.port,
            binaryPath: this.binaryPath,
            ...(error ? { error } : {})
        };
        try {
            this.onStateChange?.(this.getState());
        } catch (err) {
            logger.warn(`[modelcapsule] state listener failed: ${toErrorMessage(err)}`);
        }
    }

    /**
     * 确保服务可用（幂等）：已就绪直接返回，启动中复用同一个 Promise，失败后再次调用会重试。
     */
    ensureReady(): Promise<void> {
        if (this.stopPromise) {
            // 正在停止：等停止流程收尾后再重新启动，避免复用到被取消的启动结果
            return this.stopPromise.then(() => this.ensureReady());
        }
        if (this.state.status === 'ready' && !this.stopping) return Promise.resolve();
        if (this.startPromise) return this.startPromise;
        this.startPromise = this.start()
            .catch((error) => {
                if (!this.stopping) {
                    const message = toErrorMessage(error);
                    this.setState('error', message);
                }
                throw error instanceof Error ? error : new Error(toErrorMessage(error));
            })
            .finally(() => {
                this.startPromise = null;
            });
        return this.startPromise;
    }

    /** 启动流程被主动 stop 打断时抛出，避免调用方误以为服务已就绪 */
    private throwIfStopped(): void {
        if (!this.stopping) return;
        throw new Error(t('error.startCancelled'));
    }

    private async start(): Promise<void> {
        this.stopping = false;
        if (await this.isHealthy()) {
            this.throwIfStopped();
            // 已有 capsule serve 在该端口运行（可能是用户手动启动的）：直接复用，不接管其生命周期
            logger.info(`[modelcapsule] reusing existing capsule serve on port ${this.port}`);
            this.ownsChild = false;
            this.setState('ready');
            return;
        }

        this.throwIfStopped();
        if (!fs.existsSync(this.binaryPath)) {
            this.setState('downloading');
        }
        await ensureCapsuleBinary({
            binaryPath: this.binaryPath,
            downloadUrl: this.downloadUrl,
            fetchImpl: this.downloadFetchImpl
        });
        this.throwIfStopped();

        this.setState('starting');
        const child = this.spawnServeProcess();
        this.child = child;
        this.ownsChild = true;
        try {
            await this.waitForReady(child);
            this.throwIfStopped();
        } catch (error) {
            await this.terminateChild(child);
            if (this.child === child) {
                this.child = null;
                this.ownsChild = false;
            }
            throw error;
        }
        this.setState('ready');
        child.once('exit', (code, signal) => {
            if (this.stopping) return;
            if (this.child === child) {
                this.child = null;
                this.ownsChild = false;
            }
            const reason = describeExit(code, signal);
            logger.warn(`[modelcapsule] capsule serve exited unexpectedly (${reason})`);
            this.setState('error', t('error.serviceStopped', { message: reason }));
        });
    }

    private spawnServeProcess(): ChildProcess {
        const child = this.spawnImpl(
            this.binaryPath,
            ['serve', '--port', String(this.port), '--api-key', this.apiKey],
            {
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true,
                env: { ...process.env }
            }
        );
        child.stdout?.on('data', (chunk: Buffer) => {
            const text = chunk.toString().trim();
            if (text) logger.info(`[modelcapsule] ${text}`);
        });
        child.stderr?.on('data', (chunk: Buffer) => {
            const text = chunk.toString().trim();
            if (text) logger.warn(`[modelcapsule] ${text}`);
        });
        return child;
    }

    private async waitForReady(child: ChildProcess): Promise<void> {
        const deadline = Date.now() + this.readyTimeoutMs;
        const watch: {
            exit: { code: number | null; signal: NodeJS.Signals | null } | null;
            spawnError: Error | null;
            stderrTail: string;
        } = { exit: null, spawnError: null, stderrTail: '' };
        const onStderr = (chunk: Buffer) => {
            watch.stderrTail = (watch.stderrTail + chunk.toString()).slice(-2000);
        };
        const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
            watch.exit = { code, signal };
        };
        const onError = (error: Error) => {
            watch.spawnError = error;
        };
        child.stderr?.on('data', onStderr);
        child.once('exit', onExit);
        child.once('error', onError);
        try {
            while (Date.now() < deadline) {
                if (watch.spawnError) {
                    throw new Error(t('error.startFailed', { message: watch.spawnError.message }));
                }
                if (watch.exit) {
                    const detail = watch.stderrTail.trim();
                    const reason = describeExit(watch.exit.code, watch.exit.signal) + (detail ? `: ${detail}` : '');
                    throw new Error(t('error.serviceStopped', { message: reason }));
                }
                if (await this.isHealthy()) return;
                await delay(this.healthPollIntervalMs);
            }
            throw new Error(t('error.startTimeout'));
        } finally {
            child.off('exit', onExit);
            child.off('error', onError);
            child.stderr?.off('data', onStderr);
        }
    }

    private async isHealthy(): Promise<boolean> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), HEALTH_CHECK_TIMEOUT_MS);
        timer.unref?.();
        try {
            const response = await this.fetchImpl(`${this.baseUrl}/health`, {
                signal: controller.signal,
                headers: this.authHeaders()
            });
            if (!response.ok) return false;
            const data = (await response.json().catch(() => null)) as { status?: unknown } | null;
            return data?.status === 'ok';
        } catch {
            return false;
        } finally {
            clearTimeout(timer);
        }
    }

    private async request(pathname: string, init?: RequestInit): Promise<Response> {
        let response: Response;
        try {
            response = await this.fetchImpl(`${this.baseUrl}${pathname}`, {
                ...init,
                headers: this.authHeaders(init?.headers)
            });
        } catch (error) {
            throw new Error(t('error.requestFailed', { message: toErrorMessage(error) }));
        }
        if (!response.ok) {
            const message = await readCapsuleErrorMessage(response);
            throw new Error(message || t('error.requestFailed', { message: `HTTP ${response.status}` }));
        }
        return response;
    }

    /** 查询仓库中适配本机的模型列表（/manage/search） */
    async search(keyword: string = ''): Promise<CapsuleCatalogItem[]> {
        const query = keyword ? `?keyword=${encodeURIComponent(keyword)}` : '';
        const response = await this.request(`/manage/search${query}`);
        const data: unknown = await response.json();
        if (!Array.isArray(data)) {
            throw new Error(t('error.requestFailed', { message: 'invalid search response' }));
        }
        return data as CapsuleCatalogItem[];
    }

    /** 查询已安装模型列表（/v1/models） */
    async listInstalled(): Promise<CapsuleInstalledModel[]> {
        const response = await this.request('/v1/models');
        const data = (await response.json()) as { data?: unknown };
        return Array.isArray(data?.data) ? (data.data as CapsuleInstalledModel[]) : [];
    }

    /** 查询服务运行指标与累计用量（/manage/capsule/stats），带超时避免轮询请求长期挂起 */
    async getServiceStats(timeoutMs: number = STATS_REQUEST_TIMEOUT_MS): Promise<CapsuleServiceStats> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        timer.unref?.();
        try {
            const response = await this.request('/manage/capsule/stats', { signal: controller.signal });
            const data = (await response.json()) as CapsuleServiceStats | null;
            return data && typeof data === 'object' ? data : {};
        } finally {
            clearTimeout(timer);
        }
    }

    /** 清空服务端累计统计（/manage/capsule/stats/reset） */
    async resetServiceStats(): Promise<void> {
        await this.request('/manage/capsule/stats/reset', { method: 'POST' });
    }

    /** 流式安装模型（NDJSON 进度通过 onEvent 回调上报） */
    async install(id: string, onEvent?: (event: CapsuleInstallEvent) => void): Promise<CapsuleInstallEvent> {
        return await this.runModelJob('install', id, onEvent);
    }

    /** 流式升级已安装模型（NDJSON 进度通过 onEvent 回调上报） */
    async upgrade(id: string, onEvent?: (event: CapsuleInstallEvent) => void): Promise<CapsuleInstallEvent> {
        return await this.runModelJob('upgrade', id, onEvent);
    }

    private async runModelJob(
        action: 'install' | 'upgrade',
        id: string,
        onEvent?: (event: CapsuleInstallEvent) => void
    ): Promise<CapsuleInstallEvent> {
        const failureMessage = t(action === 'upgrade' ? 'error.upgradeFailed' : 'error.installFailed');
        const response = await this.request(
            `/manage/${action}?capsule-id=${encodeURIComponent(id)}&stream=1`,
            { method: 'POST' }
        );
        const contentType = response.headers.get('content-type') ?? '';
        if (!contentType.includes('application/x-ndjson')) {
            const data = (await response.json()) as CapsuleInstallEvent;
            onEvent?.(data);
            if (data?.status === 'failed') {
                throw new Error(data.error || failureMessage);
            }
            return data;
        }
        const reader = response.body?.getReader();
        if (!reader) {
            throw new Error(failureMessage);
        }
        const decoder = new TextDecoder();
        const state: { terminal: CapsuleInstallEvent | null } = { terminal: null };
        const handleLine = (line: string) => {
            const trimmed = line.trim();
            if (!trimmed) return;
            let event: CapsuleInstallEvent;
            try {
                event = JSON.parse(trimmed) as CapsuleInstallEvent;
            } catch {
                return;
            }
            onEvent?.(event);
            if (event.status === 'installed' || event.status === 'failed') {
                state.terminal = event;
            }
        };
        let buffer = '';
        try {
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                let index = buffer.indexOf('\n');
                while (index >= 0) {
                    handleLine(buffer.slice(0, index));
                    buffer = buffer.slice(index + 1);
                    index = buffer.indexOf('\n');
                }
            }
            buffer += decoder.decode();
            if (buffer) handleLine(buffer);
        } finally {
            reader.releaseLock();
        }
        if (!state.terminal) {
            throw new Error(failureMessage);
        }
        if (state.terminal.status === 'failed') {
            throw new Error(state.terminal.error || failureMessage);
        }
        return state.terminal;
    }

    /** 卸载模型（/manage/uninstall） */
    async uninstall(id: string): Promise<{ id?: string; status?: string; version?: string }> {
        const response = await this.request(`/manage/uninstall?capsule-id=${encodeURIComponent(id)}`, {
            method: 'POST'
        });
        return (await response.json()) as { id?: string; status?: string; version?: string };
    }

    /** 应用退出时优雅终止自己拉起的 capsule serve（等待其卸载模型并退出） */
    async stop(): Promise<void> {
        if (this.stopPromise) return this.stopPromise;
        this.stopping = true;
        const run = this.runStop().finally(() => {
            if (this.stopPromise === run) this.stopPromise = null;
        });
        this.stopPromise = run;
        return run;
    }

    private async runStop(): Promise<void> {
        const child = this.child;
        this.child = null;
        this.ownsChild = false;
        if (child) {
            await this.terminateChild(child);
        }
        if (this.startPromise) {
            // 等被本次 stop 取消的启动流程收尾，避免后续 ensureReady 复用旧的启动 Promise
            await this.startPromise.catch(() => undefined);
        }
        if (this.state.status !== 'idle') {
            this.setState('idle');
        }
    }

    private terminateChild(child: ChildProcess): Promise<void> {
        if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
        return new Promise((resolve) => {
            let settled = false;
            const timers: { grace?: NodeJS.Timeout; kill?: NodeJS.Timeout } = {};
            const finish = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timers.grace);
                clearTimeout(timers.kill);
                resolve();
            };
            child.once('exit', finish);
            try {
                child.kill('SIGTERM');
            } catch {
                finish();
                return;
            }
            timers.grace = setTimeout(() => {
                try {
                    child.kill('SIGKILL');
                } catch {
                    /* 进程可能已退出 */
                }
            }, STOP_GRACE_TIMEOUT_MS);
            timers.kill = setTimeout(finish, STOP_GRACE_TIMEOUT_MS + 1000);
            timers.grace.unref?.();
            timers.kill.unref?.();
        });
    }
}
