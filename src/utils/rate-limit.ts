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
 * HTTP 限流的识别、分档与有限退避重试（插件市场清单与插件归档包共用）。
 *
 * 各家托管站点的限流信号并不统一：
 * - GitCode：`api/v5` raw 端点对匿名访问共享 50 次/分钟、10 万次/小时，回 429，
 *   body 里写明**被击穿的那一档**（`Threshold: 50 times per user per Minute.`），
 *   且不带 Retry-After；
 * - GitHub：匿名配额耗尽走 **403** + `x-ratelimit-remaining: 0`，不是 429；
 * - 一部分 CDN：用 **503** + `Retry-After` 表达「稍后再来」。
 *
 * 只有拿到 body 才知道命中的是分钟级还是小时级：分钟级停手几秒通常就恢复，值得退避；
 * 小时级整段耗尽时几秒的退避改变不了结果，让用户白等两轮反而更糟。
 *
 * 本模块只依赖标准库、不含本地化：失败统一抛 `RateLimitedError`（`scope` 携带档位），
 * 由调用方（pluginmgr / benchmark）包装成各自的用户文案。
 */

/** 命中的配额档位；`unknown` 是服务端没说清楚（网关直接回 HTML 等） */
export type RateLimitScope = 'minute' | 'hour' | 'unknown';

/** 默认退避间隔：实测分钟级配额（50 次/分钟）停手 5~6 秒即恢复，两次足够跨过 */
export const DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS = [2000, 5000];

/** 退避上限：服务端要求等更久时对用户来说就是失败，不如立刻给出限流文案 */
export const MAX_RATE_LIMIT_RETRY_DELAY_MS = 10000;

/** 被限流：`scope` 让调用方能区分「稍后重试」与「改用离线安装」 */
export class RateLimitedError extends Error {
    readonly scope: RateLimitScope;

    constructor(scope: RateLimitScope, message: string = `rate limited: ${scope}`) {
        super(message);
        this.name = 'RateLimitedError';
        this.scope = scope;
    }
}

/** 429 响应体里带着命中的配额档位，据此区分「等一会儿就好」和「短时间内一直会失败」 */
export function rateLimitScopeOf(body: string): 'minute' | 'hour' | undefined {
    // 网关只把被击穿的那一档写进 Threshold 行；没有这行时退回全文匹配
    const threshold = /threshold[^\n]*/i.exec(body)?.[0] ?? body;
    // 两档同时出现在同一行时按分钟级处理：退避几秒就可能恢复，误判成小时级会让用户
    // 直接放弃安装；反过来误判的代价只是多等一轮
    if (/per\s+minute|每分钟/i.test(threshold)) return 'minute';
    if (/per\s+hour|每小时/i.test(threshold)) return 'hour';
    return undefined;
}

/**
 * 这个响应是不是「被限流」，而不是别的失败。
 *
 * 只看 429 会漏掉两类主流形态：GitHub 的匿名配额耗尽走 403（带
 * `x-ratelimit-remaining: 0`），一部分 CDN 用 503 + Retry-After。漏判的后果是把
 * 「稍后再来」报成「地址写错了」，把用户引向错误的排查方向。
 */
export function isRateLimitResponse(response: Response): boolean {
    if (response.status === 429) return true;
    if (response.status === 403 && (response.headers.get('x-ratelimit-remaining') ?? '').trim() === '0') {
        return true;
    }
    return response.status === 503 && Boolean((response.headers.get('retry-after') ?? '').trim());
}

/**
 * 服务端明确要求等多久就等多久（GitCode 的网关不给 Retry-After，别的 CDN 会给）。
 * 超过上限返回 null：等不起，按限流上报比让用户对着进度条干等更诚实。
 *
 * 服务端给的等待时间原样照办；只有回落到我们自己定的间隔时才加抖动——见 `jitterMs`。
 */
export function rateLimitRetryDelay(response: Response, fallbackMs: number): number | null {
    const header = (response.headers.get('retry-after') ?? '').trim();
    // 没有 Retry-After 时先看额度重置时间：GitHub 这类平台只给 x-ratelimit-reset，
    // 拿它算出来的等待通常以小时计，会直接越过上限、不留无意义的退避
    const serverDelayMs = header ? parseRetryAfter(header) : rateLimitResetDelayMs(response);
    if (serverDelayMs !== undefined) {
        return serverDelayMs > MAX_RATE_LIMIT_RETRY_DELAY_MS ? null : serverDelayMs;
    }
    const jittered = jitterMs(fallbackMs);
    return jittered > MAX_RATE_LIMIT_RETRY_DELAY_MS ? null : jittered;
}

/**
 * 给自定的退避间隔加 ±20% 抖动。
 *
 * 配额是所有匿名调用者共享的：命中限流的那一刻，所有人手上的固定间隔会让重试同步落在
 * 同一秒，把拥塞再放大一轮。抖动只用于我们自己的间隔，服务端给出的等待时间不动。
 */
function jitterMs(delayMs: number): number {
    if (delayMs <= 0) return 0;
    return Math.round(delayMs * (0.8 + Math.random() * 0.4));
}

/**
 * 额度重置时间（`x-ratelimit-reset`，epoch 秒）距现在的毫秒数。
 *
 * 有的平台既不给 Retry-After 也不在 body 里说档位，只把这个头放出来。
 */
function rateLimitResetDelayMs(response: Response): number | undefined {
    const header = (response.headers.get('x-ratelimit-reset') ?? '').trim();
    if (!header) return undefined;
    const resetAt = Number(header);
    if (!Number.isFinite(resetAt) || resetAt <= 0) return undefined;
    return Math.max(0, resetAt * 1000 - Date.now());
}

/**
 * body 没说档位时用重置时间兜底：要等超过退避上限，说明这是以小时计的配额，
 * 报「稍等片刻」只会让用户反复重试。
 */
function rateLimitScopeFromReset(response: Response): 'hour' | undefined {
    const delayMs = rateLimitResetDelayMs(response);
    return delayMs !== undefined && delayMs > MAX_RATE_LIMIT_RETRY_DELAY_MS ? 'hour' : undefined;
}

/** 规范允许两种形态：秒数，或 HTTP-date（`Wed, 21 Oct 2015 07:28:00 GMT`） */
function parseRetryAfter(header: string): number | undefined {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
    const timestamp = Date.parse(header);
    if (!Number.isFinite(timestamp)) return undefined;
    return Math.max(0, timestamp - Date.now());
}

/**
 * 等待一段退避时间。
 *
 * 不 `unref()`：这条定时器是调用方 await 的对象，unref 掉之后（纯 CLI 单跑、事件
 * 循环上再没有别的句柄时）进程可能在退避结束前就退出，安装变成「无输出地消失」。
 */
export function waitForRetry(delayMs: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, delayMs);
    });
}

/**
 * 对限流响应做有限次退避重试，其余状态原样返回。
 *
 * **小时级配额整段耗尽时几秒的退避改变不了结果**，直接从响应体认出来上报重档，
 * 不让用户白等两轮；重试耗尽后同样抛出，`scope` 让界面能区分文案。
 *
 * `fetchOnce` 用闭包而不是 `(input, init)` 是因为调用方每次重试都要重建超时信号
 * （`AbortSignal.timeout` 从创建那一刻开始计时，复用会让总预算被首跳吃掉）。
 */
export async function fetchWithRateLimitRetry(
    fetchOnce: () => Promise<Response>,
    delays: number[] = DEFAULT_RATE_LIMIT_RETRY_DELAYS_MS
): Promise<Response> {
    for (let attempt = 0; ; attempt += 1) {
        const response = await fetchOnce();
        if (!isRateLimitResponse(response)) return response;
        // 读完 body 才能认出档位；顺带把连接退回连接池
        const body = await response.text().catch(() => '');
        const scope = rateLimitScopeOf(body) ?? rateLimitScopeFromReset(response) ?? 'unknown';
        if (scope === 'hour' || attempt >= delays.length) throw new RateLimitedError(scope);
        const delayMs = rateLimitRetryDelay(response, delays[attempt]);
        if (delayMs === null) throw new RateLimitedError(scope);
        await waitForRetry(delayMs);
    }
}
