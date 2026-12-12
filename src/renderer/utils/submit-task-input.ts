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

import { createRendererTranslator } from '../locale.js';

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 100;
export const TASK_INPUT_TIMEOUT_MS = 30_000;

export class TaskInputTimeoutError extends Error {
    constructor(translate = createRendererTranslator()) {
        super(translate('renderer.homepage.sendFailed.timeout'));
    }
}

export async function awaitTaskInputReply<T>(
    reply: PromiseLike<T> | T,
    timeoutMs: number,
    timeout: TaskInputTimeoutError
): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            reply,
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => reject(timeout), timeoutMs);
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
}

export async function submitTaskInput(
    task: string | (() => Promise<string>),
    details: object & { submissionId?: string }
): Promise<void> {
    const request = { ...details, submissionId: details.submissionId ?? crypto.randomUUID() };
    const timeout = new TaskInputTimeoutError();
    const deadline = Date.now() + TASK_INPUT_TIMEOUT_MS;
    const waitFor = <T>(reply: () => Promise<T>): Promise<T> => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw timeout;
        return awaitTaskInputReply(reply(), remaining, timeout);
    };
    let taskId: string | undefined;
    for (let retry = 0; ; retry++) {
        let rejection: string | undefined;
        try {
            taskId ??= typeof task === 'string' ? task : await waitFor(task);
            const targetId = taskId;
            if (window.taskManagerAPI.submitMessageResult) {
                const result = await waitFor(() => window.taskManagerAPI.submitMessageResult!(targetId, request));
                if (result.status === 'error') rejection = result.message;
            } else {
                await waitFor(() => window.taskManagerAPI.submitMessage(targetId, request));
            }
        } catch (error) {
            if (error === timeout || retry === MAX_RETRIES) throw error;
            await new Promise<void>((resolve) => setTimeout(resolve, RETRY_DELAY_MS * (retry + 1)));
            continue;
        }
        if (rejection !== undefined) throw new Error(rejection);
        return;
    }
}
