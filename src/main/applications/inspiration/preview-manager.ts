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

import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import {
    fillInspirationPreviewPlaceholders,
    splitInspirationPreviewArgs,
    type InspirationPreviewWebEntry
} from './common.js';
import type { InspirationPreviewTarget } from './contracts.js';
import { InspirationError } from './prepare.js';
import { findExecutableInPath } from '../../utils/shellExec.js';
import { logger } from '../../utils/logger.js';

/** 预览服务固定监听回环地址；端口由 OpenDesk 选空闲端口后经占位符与环境变量告知案例脚本 */
export const INSPIRATION_PREVIEW_HOST = '127.0.0.1';
const PREVIEW_START_TIMEOUT_MS = 15_000;
const PREVIEW_PORT_POLL_MS = 200;
// 预览期间渲染层定期发心跳；超过该时长没有心跳（页面已关闭）则回收预览进程
const PREVIEW_HEARTBEAT_INTERVAL_MS = 30_000;
const PREVIEW_IDLE_TIMEOUT_MS = 5 * 60_000;

interface PreviewSession {
    process: ChildProcess;
    url: string;
    lastHeartbeat: number;
}

export interface InspirationPreviewManagerOptions {
    /** 解析案例目录与预览条目；案例不存在或条目类型不符时抛错 */
    resolveTarget: (caseId: string, entryIndex: number) => Promise<InspirationPreviewTarget>;
    /** 选一个空闲端口（测试可替换） */
    pickPort?: () => Promise<number>;
    /** 按 PATH 查找解释器（测试可替换） */
    findExecutable?: (name: string) => string | null;
}

function sessionKey(caseId: string, entryIndex: number): string {
    return `${caseId}#${entryIndex}`;
}

function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, INSPIRATION_PREVIEW_HOST, () => {
            const address = server.address();
            const port = typeof address === 'object' && address ? address.port : 0;
            server.close(() => (port ? resolve(port) : reject(new Error('No preview port available'))));
        });
    });
}

function canConnect(port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = net.connect({ host: INSPIRATION_PREVIEW_HOST, port });
        const finish = (connected: boolean) => {
            socket.destroy();
            resolve(connected);
        };
        socket.setTimeout(1000, () => finish(false));
        socket.once('connect', () => finish(true));
        socket.once('error', () => finish(false));
    });
}

/** 轮询直到端口可连接（服务已就绪）；进程提前退出或超时均视为启动失败 */
async function waitForPort(child: ChildProcess, port: number): Promise<void> {
    const deadline = Date.now() + PREVIEW_START_TIMEOUT_MS;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) throw new Error('Preview process exited before listening');
        if (await canConnect(port)) return;
        await new Promise((resolve) => setTimeout(resolve, PREVIEW_PORT_POLL_MS));
    }
    throw new Error('Preview process did not start listening in time');
}

export class InspirationPreviewManager {
    private readonly sessions = new Map<string, PreviewSession>();
    private readonly starting = new Map<string, Promise<{ url: string }>>();
    private readonly pickPort: () => Promise<number>;
    private readonly findExecutable: (name: string) => string | null;
    private sweeper?: NodeJS.Timeout;

    constructor(private readonly options: InspirationPreviewManagerOptions) {
        this.pickPort = options.pickPort ?? freePort;
        this.findExecutable = options.findExecutable ?? findExecutableInPath;
    }

    /** 启动 web 预览服务；同一案例同一页签已在运行（或正在启动）时直接复用 */
    async start(caseId: string, entryIndex: number): Promise<{ url: string }> {
        const key = sessionKey(caseId, entryIndex);
        const running = this.sessions.get(key);
        if (running) return { url: running.url };
        const pending = this.starting.get(key);
        if (pending) return pending;
        const promise = this.startOnce(key, caseId, entryIndex).finally(() => this.starting.delete(key));
        this.starting.set(key, promise);
        return promise;
    }

    private async startOnce(key: string, caseId: string, entryIndex: number): Promise<{ url: string }> {
        const target = await this.options.resolveTarget(caseId, entryIndex);
        if (target.entry.type !== 'web') throw new InspirationError('invalidAsset');
        const port = await this.pickPort();
        const url = fillInspirationPreviewPlaceholders(target.entry.previewUrl, INSPIRATION_PREVIEW_HOST, port);
        const child = this.spawnProcess(target, port);
        // 持续读取并丢弃 stdout：管道写满后预览进程会卡在写启动日志上，永远不会监听端口
        child.stdout?.resume();
        // 启动失败的常见原因是脚本报错，保留末尾日志便于排查
        let diagnostics = '';
        child.stderr?.on('data', (chunk: Buffer) => {
            diagnostics = (diagnostics + chunk.toString()).slice(-4000);
        });
        try {
            await this.awaitSpawned(child);
            await waitForPort(child, port);
        } catch (error) {
            this.kill(child);
            logger.warn(`[inspiration] preview server failed to start for ${key}: ${String(error)}\n${diagnostics}`);
            throw new InspirationError('previewStartFailed');
        }
        const session: PreviewSession = { process: child, url, lastHeartbeat: Date.now() };
        this.sessions.set(key, session);
        if (!this.sweeper) {
            this.sweeper = setInterval(() => this.sweep(), PREVIEW_HEARTBEAT_INTERVAL_MS);
            this.sweeper.unref();
        }
        child.once('exit', () => {
            if (this.sessions.get(key) === session) this.drop(key);
        });
        return { url };
    }

    /** command 条目在用户点击「打开」后才执行；进程成功拉起即返回，不等待命令结束 */
    async runCommand(caseId: string, entryIndex: number): Promise<void> {
        const target = await this.options.resolveTarget(caseId, entryIndex);
        if (target.entry.type !== 'command') throw new InspirationError('invalidAsset');
        // 与 web 条目同口径：分配端口并注入 HOST / PORT，命令可自行决定是否监听或访问预览服务
        const port = await this.pickPort();
        const child = this.spawnProcess(target, port);
        child.stdout?.resume();
        child.stderr?.resume();
        try {
            await this.awaitSpawned(child);
        } catch (error) {
            logger.warn(`[inspiration] preview command failed to start: ${String(error)}`);
            throw new InspirationError('commandStartFailed');
        }
        child.once('exit', (code) => {
            if (code !== 0) logger.warn(`[inspiration] preview command exited with code ${code}`);
        });
    }

    private awaitSpawned(child: ChildProcess): Promise<void> {
        return new Promise((resolve, reject) => {
            child.once('spawn', () => resolve());
            child.once('error', reject);
        });
    }

    private resolveInterpreter(interpreter: InspirationPreviewWebEntry['interpreter']): {
        command: string;
        env: Record<string, string>;
    } {
        const found =
            interpreter === 'node'
                ? this.findExecutable('node')
                : (this.findExecutable('python') ?? this.findExecutable('python3'));
        if (found) return { command: found, env: {} };
        // 用户机器没有安装 Node 时，回退到 Electron 自带的 Node 运行时执行案例脚本
        if (interpreter === 'node') return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } };
        throw new InspirationError('interpreterNotFound');
    }

    /**
     * 按 PATH 中的解释器启动案例脚本：cwd 为案例目录，参数按引号切分且不经 shell，
     * ${HOST} / ${PORT} 替换为实际值并同时以环境变量注入（web 与 command 条目都会分配端口）。
     */
    private spawnProcess(target: InspirationPreviewTarget, port: number): ChildProcess {
        const interpreter = this.resolveInterpreter(target.entry.interpreter);
        const args = splitInspirationPreviewArgs(target.entry.args).map((token) =>
            fillInspirationPreviewPlaceholders(token, INSPIRATION_PREVIEW_HOST, port)
        );
        return spawn(interpreter.command, args, {
            cwd: target.directory,
            env: {
                ...process.env,
                ...interpreter.env,
                HOST: INSPIRATION_PREVIEW_HOST,
                PORT: String(port)
            },
            // POSIX 下脱离父进程组，才能在回收时整组终止案例脚本派生的子进程
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
            shell: false
        });
    }

    private kill(child: ChildProcess): void {
        if (!child.pid) return;
        const pid = child.pid;
        try {
            if (process.platform === 'win32') {
                const killer = spawn('taskkill', ['/F', '/T', '/PID', String(pid)], {
                    stdio: 'ignore',
                    windowsHide: true
                });
                const fallback = () => {
                    try {
                        child.kill('SIGTERM');
                    } catch {
                        /* 进程可能已退出 */
                    }
                };
                killer.once('error', fallback);
                killer.once('exit', (code) => {
                    if (code !== 0) fallback();
                });
                killer.unref();
            } else {
                process.kill(-pid, 'SIGTERM');
                setTimeout(() => {
                    try {
                        process.kill(-pid, 'SIGKILL');
                    } catch {
                        /* 进程组已退出 */
                    }
                }, 1000).unref();
            }
        } catch {
            // 进程（组）已退出
        }
    }

    /** 渲染层心跳：页面仍在展示该预览页签，顺延其回收期限 */
    heartbeat(caseId: string, entryIndex: number): void {
        const session = this.sessions.get(sessionKey(caseId, entryIndex));
        if (session) session.lastHeartbeat = Date.now();
    }

    /** 回收超过空闲期限没有心跳的预览服务；测试可传入模拟时间 */
    sweep(now = Date.now()): void {
        for (const [key, session] of this.sessions) {
            if (now - session.lastHeartbeat >= PREVIEW_IDLE_TIMEOUT_MS) this.drop(key);
        }
    }

    /** 案例被更新或卸载后调用：停止该案例的全部预览服务，下次打开按新内容重新启动 */
    stopCase(caseId: string): void {
        for (const key of [...this.sessions.keys()]) {
            if (key.startsWith(`${caseId}#`)) this.drop(key);
        }
    }

    stopAll(): void {
        for (const key of [...this.sessions.keys()]) this.drop(key);
    }

    private drop(key: string): void {
        const session = this.sessions.get(key);
        if (!session) return;
        this.sessions.delete(key);
        this.kill(session.process);
        if (!this.sessions.size && this.sweeper) {
            clearInterval(this.sweeper);
            this.sweeper = undefined;
        }
    }
}
