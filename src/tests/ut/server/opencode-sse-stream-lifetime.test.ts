import { jest } from '@jest/globals';
import type { Hono } from 'hono';
import { EventRoutes } from '../../../main/server/opencode/routes/event.js';
import { GlobalRoutes } from '../../../main/server/opencode/routes/global.js';
import { runSseSession } from '../../../main/server/opencode/sse-lifecycle.js';

type Timer = ReturnType<typeof setInterval>;

const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const ENDPOINTS: Array<[string, () => Hono]> = [
    ['/event', EventRoutes],
    ['/global/event', GlobalRoutes]
];

interface TimerProbe {
    /** Interval delay requested for every interval the code under test created. */
    delays: (number | undefined)[];
    /** Timers whose clearInterval has been observed. */
    cleared: Set<Timer>;
    restore: () => void;
}

/**
 * Track interval timers through the global functions. `jest.spyOn(global, …)` is
 * not portable: depending on the runtime `setInterval` is not an own property of
 * `global`, so spyOn refuses to wrap it. Plain assignment with a manual restore
 * works on every supported Node version.
 */
function probeIntervalTimers(): TimerProbe {
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    const created: Timer[] = [];
    const delays: (number | undefined)[] = [];
    const cleared = new Set<Timer>();

    globalThis.setInterval = ((fn: () => void, ms?: number, ...args: unknown[]) => {
        const timer = (realSetInterval as unknown as (...a: unknown[]) => Timer)(fn, ms, ...args);
        created.push(timer);
        delays.push(ms);
        return timer;
    }) as unknown as typeof setInterval;

    globalThis.clearInterval = ((timer?: Timer) => {
        if (timer) {
            cleared.add(timer);
        }
        return realClearInterval(timer as Timer);
    }) as unknown as typeof clearInterval;

    return {
        delays,
        cleared,
        restore: () => {
            globalThis.setInterval = realSetInterval;
            globalThis.clearInterval = realClearInterval;
            for (const timer of created) {
                realClearInterval(timer);
            }
        }
    };
}

/**
 * Both SSE endpoints used to learn that the stream ended by polling a `done`
 * flag with setInterval(…, 1000). The poll only stops once `done` flips, which
 * needs `stream.onAbort` to fire; a stream that never reports an abort leaves it
 * running for the lifetime of the process. Settling the handler when the stream
 * ends needs no timer at all.
 */
describe.each(ENDPOINTS)('%s SSE stream lifetime', (_endpointName, routes) => {
    let probe: TimerProbe;

    beforeEach(() => {
        probe = probeIntervalTimers();
    });

    afterEach(() => {
        probe.restore();
    });

    test('opens one heartbeat timer and no polling timer', async () => {
        const response = await routes().request('/event');
        const reader = response.body!.getReader();

        // Let the handler reach its await point and write the connected event.
        await reader.read();
        await tick();

        // Only the 10s heartbeat is legitimate; a 1s timer would be the poll
        // that used to decide when the handler may return.
        expect(probe.delays).toEqual([10_000]);

        await reader.cancel();
        await tick();
    });

    test('clears every created timer once the client goes away', async () => {
        const response = await routes().request('/event');
        const reader = response.body!.getReader();
        await reader.read();
        await tick();

        await reader.cancel();
        await tick(20);

        // A timer that was never cleared here would outlive the connection.
        expect(probe.delays).toEqual([10_000]);
        expect(probe.cleared.size).toBe(1);
    });

    test('cleans up when the abort lands during the initial write', async () => {
        // The platform reports the abort while the first write is still in
        // flight. The listener has to be attached before that write, otherwise
        // the callback never runs and the handler stays parked on `closed`.
        let abortHandler: (() => void) | undefined;
        const unsubscribe = jest.fn();
        const stream = {
            aborted: false,
            writeSSE: async () => {
                stream.aborted = true;
                abortHandler?.();
            },
            onAbort: (handler: () => void) => {
                abortHandler = handler;
            }
        } as unknown as Parameters<typeof runSseSession>[0];

        const outcome = await Promise.race([
            runSseSession(stream, {
                initial: () => ({ type: 'server.connected' }),
                heartbeat: () => ({ type: 'server.heartbeat' }),
                subscribe: () => unsubscribe
            }).then(() => 'settled'),
            tick(200).then(() => 'hung')
        ]);

        expect(outcome).toBe('settled');
        expect(unsubscribe).not.toHaveBeenCalled();
        expect(probe.delays).toEqual([]);
    });

    test('settles immediately when the stream is already aborted', async () => {
        // Covers the same window without relying on request scheduling: the
        // platform reports the stream as aborted before any subscription exists.
        const unsubscribe = jest.fn();
        const writeSSE = jest.fn(async () => undefined);

        const abortedStream = {
            writeSSE,
            onAbort: () => undefined,
            aborted: true
        } as unknown as Parameters<typeof runSseSession>[0];

        const outcome = await Promise.race([
            runSseSession(abortedStream, {
                initial: () => ({ type: 'server.connected' }),
                heartbeat: () => ({ type: 'server.heartbeat' }),
                subscribe: () => unsubscribe
            }).then(() => 'settled'),
            tick(200).then(() => 'hung')
        ]);

        expect(outcome).toBe('settled');
        expect(unsubscribe).not.toHaveBeenCalled();
        expect(probe.cleared.size).toBe(0);
        // The abort is already known here, so nothing should be written to the
        // stream at all.
        expect(writeSSE).not.toHaveBeenCalled();
    });
});
