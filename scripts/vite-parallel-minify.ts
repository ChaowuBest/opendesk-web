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
 * 并行 minify 插件。
 *
 * vite 默认的 minify 走 `vite:esbuild-transpile` 的 renderChunk 钩子，rollup 对每个
 * chunk 逐个 await，650 个 chunk 的 esbuild transform 完全串行 —— 实测占 renderer
 * 构建时长的 ~40%（58s 里约 25s），而且 esbuild transform 本身是单线程的，32 核
 * 机器上其余核心全部空转。
 *
 * 这里把 minify 挪到 generateBundle：此时所有 chunk 都已渲染完成，可以一次性丢进
 * worker 线程池并行压缩，再用压缩后的 code 覆盖 chunk.code，writeBundle 阶段照常落盘。
 * 压缩参数与 vite 自己的 resolveEsbuildTranspileOptions 保持一致（沿用 resolved
 * config 的 esbuild 选项 + minify + treeShaking + 同一 target），产物语义不变。
 * 特别注意 charset / legalComments 必须跟着 config.esbuild 走：esbuild 默认
 * charset=ascii 会把所有中文转成 \uXXXX（实测 renderer 产物因此膨胀 9MB，
 * 且 __dirname 之类长字符串的偏移全变），legalComments 默认 eof 会把
 * `/*! @license` 注释留在产物里，而 vite 默认是 none。
 *
 * 配套要求：使用本插件时必须把 `build.minify` 设为 false（否则 vite 仍会串行压一遍），
 * 并显式设置 `build.cssMinify: true`（cssMinify 默认跟随 minify，会被一起关掉）。
 * chunk 文件名里的 content hash 由 rollup 在 generateBundle 之前算好，因此 hash 基于
 * 未压缩的代码 —— 依然确定且内容寻址，只是与旧产物文件名不同。
 */

import { Worker } from 'node:worker_threads';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TransformOptions } from 'esbuild';
import type { Plugin } from 'vite';

const WORKER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'vite-parallel-minify-worker.cjs');

interface MinifyTask {
    id: number;
    code: string;
    options: Record<string, unknown>;
}

interface MinifyResult {
    id: number;
    code?: string;
    error?: string;
}

class MinifyPool {
    private readonly workers: Worker[] = [];
    private readonly pending = new Map<number, { resolve: (code: string) => void; reject: (error: Error) => void }>();
    private readonly waiting: Array<(worker: Worker | null) => void> = [];
    private readonly idle: Worker[] = [];
    private nextId = 0;
    /** worker 崩溃后置位，后续任务直接失败而不是挂起 */
    private failure: Error | null = null;
    /** close() 之后为 true：terminate 会让 worker 以非 0 码退出，不该当成崩溃 */
    private closed = false;

    constructor(size: number) {
        for (let i = 0; i < size; i++) {
            const worker = new Worker(WORKER_PATH);
            worker.on('message', (result: MinifyResult) => {
                const entry = this.pending.get(result.id);
                if (!entry) return;
                this.pending.delete(result.id);
                this.release(worker);
                if (result.error !== undefined) entry.reject(new Error(result.error));
                else entry.resolve(result.code as string);
            });
            // worker 抛错或退出时，池里的待办没有别的进展可能：一次性失败掉，
            // 唤醒所有排队者，避免 Promise.all 永久挂住导致构建卡死。
            worker.on('error', (error: Error) => {
                if (!this.closed) this.fail(error);
            });
            // 任何非 close() 触发的退出都要处理，不能只看 code !== 0：worker 内部
            // process.exit(0) 也会静默退出，而向已退出的 worker postMessage 会
            // 悄悄丢弃消息（不抛错），对应任务的 Promise 将永久挂起。
            worker.on('exit', (code) => {
                if (this.closed) return;
                this.fail(new Error(`minify worker 意外退出（code ${code}）`));
            });
            this.workers.push(worker);
            this.idle.push(worker);
        }
    }

    private fail(error: Error): void {
        this.failure ??= error;
        for (const entry of this.pending.values()) entry.reject(this.failure);
        this.pending.clear();
        this.idle.length = 0;
        while (this.waiting.length > 0) this.waiting.shift()?.(null);
    }

    /** 归还 worker，有排队任务时直接转交 */
    private release(worker: Worker): void {
        const next = this.waiting.shift();
        if (next) next(worker);
        else if (this.failure === null) this.idle.push(worker);
    }

    private acquire(): Promise<Worker> {
        if (this.failure !== null) return Promise.reject(this.failure);
        const worker = this.idle.pop();
        if (worker) return Promise.resolve(worker);
        return new Promise((resolve, reject) => {
            this.waiting.push((next) => {
                if (next) resolve(next);
                else reject(this.failure ?? new Error('minify worker 池已关闭'));
            });
        });
    }

    async minify(code: string, options: Record<string, unknown>): Promise<string> {
        const worker = await this.acquire();
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            try {
                const task: MinifyTask = { id, code, options };
                worker.postMessage(task);
            } catch (error) {
                // postMessage 会同步抛错（如 code 含不可克隆的值），此时 worker 已被借出，
                // 不归还的话后续任务会永远排队，最终把构建拖死。
                this.pending.delete(id);
                this.release(worker);
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    }

    async close(): Promise<void> {
        this.closed = true;
        for (const entry of this.pending.values()) entry.reject(new Error('minify worker 池已关闭'));
        this.pending.clear();
        while (this.waiting.length > 0) this.waiting.shift()?.(null);
        this.idle.length = 0;
        await Promise.all(this.workers.map((worker) => worker.terminate()));
        this.workers.length = 0;
    }
}

/**
 * 与 vite resolveEsbuildTranspileOptions 的 minify 分支保持一致的参数。
 * `esbuildOptions` 必须是 resolved config 里的 config.esbuild —— charset、jsx、
 * legalComments 这些都在那里，漏掉就会得到与 vite 自带 minify 不同的产物。
 * 允许 undefined：vite 的 resolved config 通常会给默认对象，但这个插件不该假设
 * 上游一定填了，缺省时退回纯 minify 参数即可。
 */
function buildMinifyOptions(
    target: string | string[] | false | undefined,
    format: string,
    esbuildOptions: TransformOptions | undefined
): TransformOptions {
    const base: TransformOptions = esbuildOptions ?? {};
    return {
        ...base,
        loader: 'js',
        target: target || undefined,
        format: format === 'cjs' ? 'cjs' : format === 'es' ? 'esm' : undefined,
        supported: {
            'dynamic-import': true,
            'import-meta': true,
            ...base.supported
        },
        minify: true,
        treeShaking: true
    };
}

export interface ParallelMinifyOptions {
    /** 压缩目标，缺省用 resolved config 里的 build.target */
    target?: string | string[] | false;
    /** 线程数，缺省按 CPU 核数取 2~12 */
    threads?: number;
    /** 是否启用，只有显式传 true 才会压缩（避免 dev 构建被误压缩） */
    enabled?: boolean;
    /**
     * 在调用线程内直接压缩，不开 worker 池。
     * `?worker` 子构建走的是独立的 rollup，vite 不会对它调用 closeBundle，
     * 在那里开线程池会留下无法回收的 worker 线程把构建进程挂住；
     * 这类子产物数量少、体积小，直接压更划算。
     */
    inline?: boolean;
}

export function parallelMinify(options: ParallelMinifyOptions = {}): Plugin {
    let pool: MinifyPool | undefined;
    let startedAt = 0;

    const minify = async (code: string, minifyOptions: TransformOptions): Promise<string> => {
        if (options.inline) {
            const { transform } = await import('esbuild');
            return (await transform(code, minifyOptions)).code;
        }
        return pool!.minify(code, minifyOptions as Record<string, unknown>);
    };

    return {
        name: 'opendesk:parallel-minify',
        // 必须排在所有插件之后：generateBundle 里再无插件依赖未压缩的 chunk.code
        enforce: 'post',
        applyToEnvironment() {
            return options.enabled === true;
        },
        buildStart() {
            startedAt = Date.now();
            if (options.inline) return;
            const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
            const envThreads = Number.parseInt(process.env.OPENDESK_MINIFY_THREADS ?? '', 10);
            const threads =
                options.threads ??
                (Number.isFinite(envThreads) && envThreads > 0 ? envThreads : null) ??
                Math.max(2, Math.min(12, cores - 2));
            pool = new MinifyPool(threads);
        },
        async generateBundle(outputOptions, bundle) {
            if (!pool && !options.inline) return;
            const config = this.environment.config;
            // esbuild: false 时 vite 自己也不做转译，这里同样跳过
            if (config.esbuild === false) return;
            const target = options.target ?? config.build.target;
            const minifyOptions = buildMinifyOptions(target, outputOptions.format, config.esbuild);
            const chunks = Object.values(bundle).filter((item) => item.type === 'chunk');
            const t0 = Date.now();
            await Promise.all(
                chunks.map(async (chunk) => {
                    chunk.code = await minify(chunk.code, minifyOptions);
                    // 代码已被改写，原 map 的列偏移全部失效；留着会指向错误位置，
                    // 比没有 map 更误导。置空让 rollup 不落盘（未压缩的 dev 构建不经过
                    // 本插件，那条路径的 map 仍然完整）。
                    if (chunk.map !== null) chunk.map = null;
                })
            );
            if (process.env.OPENDESK_BUILD_TIMING) {
                const total = chunks.reduce((sum, chunk) => sum + chunk.code.length, 0);
                console.log(
                    `[parallel-minify] ${chunks.length} chunks / ${(total / 1024 / 1024).toFixed(1)} MB，` +
                        `transform+render ${((t0 - startedAt) / 1000).toFixed(1)}s，minify ${((Date.now() - t0) / 1000).toFixed(1)}s`
                );
            }
        },
        async closeBundle() {
            await pool?.close();
            pool = undefined;
        }
    };
}
