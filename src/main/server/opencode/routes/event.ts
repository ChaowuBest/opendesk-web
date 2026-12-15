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

import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { EventBus } from '../event-bus.js';
import { runSseSession } from '../sse-lifecycle.js';

/**
 * 实例级别事件 SSE 流。
 * 对应 opencode 的 GET /event 端点。
 * SSE event name 必须是 "message"，data 是 BusEvent JSON（含 id）。
 */
export function EventRoutes() {
    const app = new Hono();

    // GET /event - 实例事件 SSE 流
    app.get('/event', async (c) => {
        c.header('Cache-Control', 'no-cache, no-transform');
        c.header('X-Accel-Buffering', 'no');
        c.header('X-Content-Type-Options', 'nosniff');

        return streamSSE(c, (stream) =>
            runSseSession(stream, {
                initial: () => ({
                    id: `evt_connected_${Date.now().toString(36)}`,
                    type: 'server.connected',
                    properties: {}
                }),
                heartbeat: () => ({
                    id: `evt_hb_${Date.now().toString(36)}`,
                    type: 'server.heartbeat',
                    properties: {}
                }),
                subscribe: (emit) => EventBus.subscribe(emit)
            })
        );
    });

    return app;
}
