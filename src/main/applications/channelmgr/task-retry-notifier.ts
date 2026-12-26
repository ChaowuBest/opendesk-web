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
 * 因此 send() 只同步更新待处理状态，渠道发送在内部串行异步执行；失败仅记日志，
 * 绝不阻塞内核的 chunk 分发路径。
 */

import { getDeliveryTarget } from '../../aikernel/types/participant.js';
import { logger } from '../../utils/logger.js';
import { BaseTaskUpdateSubscriber, type TaskState, type TaskUpdateChunk } from '../../aikernel/states/tasks.js';
import type { TaskUpdateRetryChunk } from '../../aikernel/task/types.js';

/** sendNotice 携带的重试信息（retry chunk 字段的 camelCase 投影） */
export interface ChannelRetryNoticeInfo {
    attempt: number;
    nextRetryAt: number;
    status: 'scheduled' | 'retrying';
    errorMessage: string;
}

/** 相同错误消息（归一化后）在该窗口内不重复提示 */
const RETRY_NOTICE_DEDUPE_WINDOW_MS = 5 * 60 * 1000;

export class ChannelTaskRetryNotifier extends BaseTaskUpdateSubscriber {
    private readonly task: TaskState;
    private readonly sendNotice: (task: TaskState, info: ChannelRetryNoticeInfo) => Promise<void | boolean>;

    /** 一个正在发送的通知加一个最新待处理状态，慢发送不会积压历史事件。 */
    private pending?: { chunk: TaskUpdateRetryChunk; generation: number };
    private draining = false;
    private disposed = false;
    private dedupeVersion = 0;

    /** 去重状态：上次实际发出提示的时间与归一化错误摘要、以及接受提示时的轮次代数 */
    private lastSentAt?: number;
    private lastNormalizedError?: string;
    private lastAcceptedGeneration?: number;
    private lastRecipientKey?: string;

    constructor(
        task: TaskState,
        sendNotice: (task: TaskState, info: ChannelRetryNoticeInfo) => Promise<void | boolean>
    ) {
        super();
        this.task = task;
        this.sendNotice = sendNotice;
    }

    send(chunkUpdate: TaskUpdateChunk): void {
        if (this.disposed || chunkUpdate.type !== 'retry') return;
        const retryChunk: TaskUpdateRetryChunk = chunkUpdate;
        // 等待发送可能跨越 turn：事件归属必须在接收时固定，不能在处理时认领当前轮次。
        const generation = this.task.getTurnGeneration();
        if (retryChunk.status === 'cleared') {
            this.pending = undefined;
            this.resetDedupe();
            return;
        }
        this.pending = { chunk: retryChunk, generation };
        if (this.draining) return;
        this.draining = true;
        void this.drain();
    }

    dispose(): void {
        this.disposed = true;
        this.pending = undefined;
        this.resetDedupe();
    }

    /**
     * retry chunk 处理入口（send 合并待处理状态后在此串行执行）：
     * - 仅渠道 origin 任务提示，桌面端任务静默跳过；
     * - task 已不在 running/waiting 时视为过期 turn，跳过；
     * - cleared：接收时清除待处理状态和去重状态，不发送；
     * - scheduled/retrying：去重限频——首次立即提示；相同错误（归一化后）在限频窗口内
     *   不重复；错误变化或新轮次（turn generation 变化）则立即提示。
     */
    private async onTaskUpdate(chunk: TaskUpdateRetryChunk, generation: number): Promise<void> {
        if (chunk.status === 'cleared' || generation !== this.task.getTurnGeneration()) return;
        const recipientKey = channelRecipientKey(this.task);
        if (recipientKey === undefined) return;
        if (this.task.task_status !== 'running' && this.task.task_status !== 'waiting') return;

        if (this.lastAcceptedGeneration !== undefined && generation !== this.lastAcceptedGeneration) {
            this.resetDedupe();
        }

        const normalized = normalizeErrorMessage(chunk.error_message);
        const now = Date.now();
        if (
            this.lastSentAt !== undefined &&
            this.lastRecipientKey === recipientKey &&
            this.lastNormalizedError === normalized &&
            now - this.lastSentAt < RETRY_NOTICE_DEDUPE_WINDOW_MS
        ) {
            return;
        }

        const version = this.dedupeVersion;
        const sent = await this.sendNotice(this.task, {
            attempt: chunk.attempt,
            nextRetryAt: chunk.next_retry_at,
            status: chunk.status,
            errorMessage: chunk.error_message
        });
        if (
            sent === false ||
            this.disposed ||
            version !== this.dedupeVersion ||
            channelRecipientKey(this.task) !== recipientKey ||
            generation !== this.task.getTurnGeneration()
        )
            return;
        this.lastSentAt = now;
        this.lastNormalizedError = normalized;
        this.lastAcceptedGeneration = generation;
        this.lastRecipientKey = recipientKey;
    }

    private resetDedupe(): void {
        this.dedupeVersion++;
        this.lastSentAt = undefined;
        this.lastNormalizedError = undefined;
        this.lastAcceptedGeneration = undefined;
        this.lastRecipientKey = undefined;
    }

    private async drain(): Promise<void> {
        try {
            while (this.pending && !this.disposed) {
                const { chunk, generation } = this.pending;
                this.pending = undefined;
                try {
                    await this.onTaskUpdate(chunk, generation);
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

/** 只对已成功接收提示的会话限频，出口切换或发送期间被接管不沿用旧会话记录。 */
function channelRecipientKey(task: TaskState): string | undefined {
    const origin = getDeliveryTarget(task.origin);
    if (!origin) return undefined;
    return JSON.stringify([origin.channel, origin.accountId, origin.recipientId]);
}
