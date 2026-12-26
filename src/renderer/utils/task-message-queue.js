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

import { submitTaskInput } from './submit-task-input.js';

// 仅宿主需要跨视图交接时启用。队列有待发输入时沿用原订阅，避免换页间隙漏掉停止事件。
export class TaskMessageQueue {
    pending = 0;

    static async attach(view, epoch) {
        const queue = view.queueStore.get(view.task_id) ?? new TaskMessageQueue();
        while (queue.busy) await queue.busy;
        if (!view.isConnected || epoch !== view._connectionEpoch) return;
        if (view.queueStore.delete(view.task_id)) {
            view.messageQueue = queue.items;
            view._queueAutoSendPaused = queue.paused;
            view.subscription_id = queue.subscription;
            view.task_status = queue.status;
        }
        view._queueHandoff = queue;
        queue.view = view;
    }

    begin() {
        this.pending++;
        return () => {
            if (--this.pending === 0) this.ready?.();
        };
    }

    async detach(view) {
        this.view = null;
        if (!this.pending && !view.hasQueuedMessages()) return;
        this.store = view.queueStore;
        this.taskId = view.task_id;
        this.status = view.task_status;
        this.sequence = view._snapshotTaskUpdateSequence ?? this.sequence;
        this.paused = view._queueAutoSendPaused;
        this.subscription = view.subscription_id;
        view.subscription_id = null;
        this.store.set(this.taskId, this);
        this.items = null;
        for (const progress of view._deferredTaskUpdates.drain()) this.onProgress(progress);
        // 撤回、引导和发送回执都可能改写队列，待它们落定后再交给下一视图。
        if (this.pending) {
            this.busy = new Promise((resolve) => (this.ready = resolve));
            await this.busy;
            this.busy = this.ready = null;
        }
        this.items = view.messageQueue;
        for (const item of this.items) item.submissionContext ??= view.submissionContext;
        this.drain();
    }

    onProgress = (progress) => {
        if (this.view) return this.view._taskUpdateHandler?.(progress);
        if (progress.task_update_sequence <= this.sequence) return;
        if (progress.type === 'input_queue') {
            this.paused ||=
                progress.stop_requested_by_user ||
                (progress.task_status !== 'running' && !!progress.returned_user_inputs?.length);
            return;
        }
        if (!progress.task_status || this.status === progress.task_status) return;
        this.status = progress.task_status;
        this.drain();
    };

    async drain() {
        if (!this.items || this.busy) return;
        const item = this.items[0];
        this.paused ||= this.items.some((entry) => entry.sendFailed);
        if (!item || this.paused || item.returnedInputId) {
            if (!item) this.store.delete(this.taskId);
            const id = this.subscription;
            this.subscription = null;
            if (id) void window.taskManagerAPI.unsubscribeTaskUpdate(this.taskId, id).catch(console.warn);
            return;
        }
        if (this.status === 'running') return;
        this.status = 'running';
        const { id: submissionId, submissionContext, ...input } = item;
        if (input.selectedExecutionNodeId === undefined) delete input.selectedExecutionNodeId;
        this.busy = submitTaskInput(this.taskId, { ...input, ...submissionContext, submissionId }).then(
            () => this.items.shift(),
            () => {
                item.sendFailed = true;
                this.status = 'stopped';
            }
        );
        await this.busy;
        this.busy = null;
        this.drain();
    }
}
