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

import type { SSEStreamingApi } from 'hono/streaming';

export interface SseSessionOptions {
    /** Payload written once, before the heartbeat starts. */
    initial: () => unknown;
    /** Payload written on every heartbeat tick. */
    heartbeat: () => unknown;
    /** Registers the bus listener; the returned function unsubscribes it. */
    subscribe: (emit: (payload: unknown) => void) => () => void;
    heartbeatMs?: number;
}

const DEFAULT_HEARTBEAT_MS = 10_000;

/**
 * Serve one SSE connection until it is aborted.
 *
 * The handler must not learn that the stream ended by polling a flag: the poll
 * only stops once it observes the flag, so a stream that never reports an abort
 * keeps it running for the lifetime of the process. `stop()` settles `closed`
 * directly instead, which also removes the up-to-one-interval delay before the
 * handler can return.
 */
export async function runSseSession(stream: SSEStreamingApi, options: SseSessionOptions): Promise<void> {
    let done = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let unsub: (() => void) | undefined;
    let writeQueue = Promise.resolve();
    let settle: (() => void) | undefined;
    const closed = new Promise<void>((resolve) => {
        settle = resolve;
    });

    const stop = () => {
        if (done) {
            return;
        }
        done = true;
        // Settle before cleaning up: a throwing cleanup must not leave the
        // handler waiting on `closed` forever.
        settle?.();
        try {
            if (heartbeat) {
                clearInterval(heartbeat);
            }
            unsub?.();
        } catch {
            // The stream is already closing, so a cleanup failure cannot be
            // reported to anyone.
        }
    };

    const writeEvent = (payload: unknown) => {
        writeQueue = writeQueue
            .then(async () => {
                if (done) {
                    return;
                }
                await stream.writeSSE({ event: 'message', data: JSON.stringify(payload) });
            })
            .catch(stop);
    };

    // Listen for aborts before the first write: a client can disappear while
    // that write is in flight, and an abort that lands before the listener is
    // attached is never replayed, leaving the handler parked on `closed`.
    stream.onAbort(stop);
    if (stream.aborted) {
        stop();
        return;
    }

    await stream.writeSSE({ event: 'message', data: JSON.stringify(options.initial()) });
    if (done) {
        return;
    }

    heartbeat = setInterval(() => {
        if (done) {
            return;
        }
        writeEvent(options.heartbeat());
    }, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);

    unsub = options.subscribe((payload) => {
        if (done) {
            return;
        }
        writeEvent(payload);
    });

    await closed;
}
