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
 * 渠道任务 LLM 自动重试的提示订阅器。
 *
 * 订阅 TaskState 发布的 retry chunk（内核 LLM 自动重试窗口，见 completion.ts 的
 * sendRetryFeedbackForTask），对渠道 origin 的任务实时发送重试提示。
 *
 * 非阻塞约定：publishTaskUpdate 对订阅者 send 是同步分发且不 await 返回值，
 * 因此 send() 只同步入队，渠道发送在内部串行队列异步执行；失败仅记日志，
 * 绝不阻塞内核的 chunk 分发路径。
 */

import { logger } from '../../utils/logger.js';
import { BaseTaskUpdateSubscriber, type TaskState, type TaskUpdateChunk } from '../../aikernel/states/tasks.js';
import type { TaskUpdateRetryChunk } from '../../aikernel/task/types.js';

/** sendNotice 携带的重试信息（retry chunk 字段的 camelCase 投影） */
export interface ChannelRetryNoticeInfo {
    attempt: number;
    delayMs: number;
    errorMessage: string;
}

/** 相同错误消息（归一化后）在该窗口内不重复提示 */
const RETRY_NOTICE_DEDUPE_WINDOW_MS = 5 * 60 * 1000;

export class ChannelTaskRetryNotifier extends BaseTaskUpdateSubscriber {
    private readonly task: TaskState;
    private readonly sendNotice: (task: TaskState, info: ChannelRetryNoticeInfo) => Promise<void>;

    /** 内部串行发送队列：send() 同步入队，drain 顺序执行 */
    private queue: Array<() => Promise<void>> = [];
    private draining = false;

    /** 去重状态：上次实际发出提示的时间与归一化错误摘要、以及接受提示时的轮次代数 */
    private lastSentAt?: number;
    private lastNormalizedError?: string;
    private lastAcceptedGeneration?: number;

    constructor(task: TaskState, sendNotice: (task: TaskState, info: ChannelRetryNoticeInfo) => Promise<void>) {
        super();
        this.task = task;
        this.sendNotice = sendNotice;
    }

    send(chunkUpdate: TaskUpdateChunk): void {
        if (chunkUpdate.type !== 'retry') return;
        const retryChunk: TaskUpdateRetryChunk = chunkUpdate;
        // 队列可能跨越 turn：事件归属必须在接收时固定，不能在出队时认领当前轮次。
        const generation = this.task.getTurnGeneration();
        this.enqueue(() => this.onTaskUpdate(retryChunk, generation));
    }

    /**
     * retry chunk 处理入口（send 同步入队后在此串行执行）：
     * - 仅渠道 origin 任务提示，桌面端任务静默跳过；
     * - task 已不在 running/waiting 时视为过期 turn，跳过；
     * - cleared：重置去重状态，不发送；
     * - scheduled/retrying：去重限频——首次立即提示；相同错误（归一化后）在限频窗口内
     *   不重复；错误变化或新轮次（turn generation 变化）则立即提示。
     */
    private async onTaskUpdate(chunk: TaskUpdateRetryChunk, generation: number): Promise<void> {
        if (generation !== this.task.getTurnGeneration()) return;
        if (this.task.origin?.type !== 'channel') return;
        if (this.task.task_status !== 'running' && this.task.task_status !== 'waiting') return;

        if (chunk.status === 'cleared') {
            this.resetDedupe();
            return;
        }

        if (this.lastAcceptedGeneration !== undefined && generation !== this.lastAcceptedGeneration) {
            this.resetDedupe();
        }

        const normalized = normalizeErrorMessage(chunk.error_message);
        const now = Date.now();
        if (
            this.lastSentAt !== undefined &&
            this.lastNormalizedError === normalized &&
            now - this.lastSentAt < RETRY_NOTICE_DEDUPE_WINDOW_MS
        ) {
            return;
        }

        await this.sendNotice(this.task, {
            attempt: chunk.attempt,
            delayMs: chunk.delay_ms,
            errorMessage: chunk.error_message
        });
        if (generation !== this.task.getTurnGeneration()) return;
        this.lastSentAt = now;
        this.lastNormalizedError = normalized;
        this.lastAcceptedGeneration = generation;
    }

    private resetDedupe(): void {
        this.lastSentAt = undefined;
        this.lastNormalizedError = undefined;
        this.lastAcceptedGeneration = undefined;
    }

    private enqueue(job: () => Promise<void>): void {
        this.queue.push(job);
        if (this.draining) return;
        this.draining = true;
        void this.drain();
    }

    private async drain(): Promise<void> {
        try {
            while (this.queue.length > 0) {
                const job = this.queue.shift();
                if (!job) continue;
                try {
                    await job();
                } catch (err) {
                    logger.error(
                        `[channelmgr] channel retry notice failed for task ${this.task.task_id}: ${
                            err instanceof Error ? err.message : String(err)
                        }`
                    );
                }
            }
        } finally {
            this.draining = false;
        }
    }
}

/** 错误消息归一化：忽略首尾空白、内部空白差异与大小写，仅用于去重比较 */
function normalizeErrorMessage(message: string): string {
    return message.trim().replace(/\s+/g, ' ').toLowerCase();
}
