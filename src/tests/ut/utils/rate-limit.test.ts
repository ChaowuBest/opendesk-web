import { describe, expect, test, jest } from '@jest/globals';
import {
    fetchWithRateLimitRetry,
    isRateLimitResponse,
    rateLimitScopeOf,
    rateLimitRetryDelay,
    RateLimitedError,
    MAX_RATE_LIMIT_RETRY_DELAY_MS
} from '../../../utils/rate-limit.js';

/**
 * 限流识别与有限退避重试（插件市场清单与归档包共用）。
 *
 * 关键约定：
 * - 429 是限流，GitHub 的 `403 + x-ratelimit-remaining: 0` 与 CDN 的 `503 + Retry-After` 也是；
 * - 档位优先取 body 的 Threshold 行，两档同现时按分钟级（退避还可能有效）；
 * - 要等的时间优先取 Retry-After（秒数或 HTTP-date），其次取 x-ratelimit-reset；
 * - 超过退避上限或命中小时级配额时不退避，直接上报。
 */

function limitResponse(body: string, status = 429, headers: Record<string, string> = {}): Response {
    return new Response(body, { status, headers: { 'content-type': 'application/json', ...headers } });
}

function archive(): Response {
    return new Response('archive', { status: 200, headers: { 'content-length': '7' } });
}

/** 退避一律压到 0：这里断言的是「退几次」，不是「等了多久」 */
const NO_WAIT = [0, 0];

describe('rateLimitScopeOf', () => {
    test('认得出被击穿的那一档', () => {
        expect(rateLimitScopeOf('Threshold: 50 times per user per Minute.')).toBe('minute');
        expect(rateLimitScopeOf('Threshold: 10W times per user per hour.')).toBe('hour');
    });

    test('两档写在同一行时按分钟级处理', () => {
        // 误判成小时级会让用户直接放弃安装；误判成分钟级只是多等一轮
        expect(rateLimitScopeOf('50 times per minute, 100000 times per hour')).toBe('minute');
    });

    test('中文网关与无法识别的 body 都能收敛', () => {
        expect(rateLimitScopeOf('每分钟 50 次')).toBe('minute');
        expect(rateLimitScopeOf('每小时 10 万次')).toBe('hour');
        expect(rateLimitScopeOf('<html>too many requests</html>')).toBeUndefined();
    });
});

describe('isRateLimitResponse', () => {
    test('429 / GitHub 403 / 带 Retry-After 的 503 都算限流', () => {
        expect(isRateLimitResponse(limitResponse('', 429))).toBe(true);
        expect(isRateLimitResponse(limitResponse('', 403, { 'x-ratelimit-remaining': '0' }))).toBe(true);
        expect(isRateLimitResponse(limitResponse('', 503, { 'retry-after': '5' }))).toBe(true);
    });

    test('普通 403 与不带 Retry-After 的 503 不当作限流', () => {
        // 权限不足的 403 重试再多次也没用，不能混进限流分支
        expect(isRateLimitResponse(limitResponse('', 403, { 'x-ratelimit-remaining': '59' }))).toBe(false);
        expect(isRateLimitResponse(limitResponse('', 503))).toBe(false);
        expect(isRateLimitResponse(limitResponse('', 404))).toBe(false);
    });
});

describe('rateLimitRetryDelay', () => {
    test('Retry-After 的秒数与 HTTP-date 两种形态都读得懂', () => {
        expect(rateLimitRetryDelay(limitResponse('', 429, { 'retry-after': '3' }), 2000)).toBe(3000);
        const past = new Date(Date.now() - 60_000).toUTCString();
        expect(rateLimitRetryDelay(limitResponse('', 429, { 'retry-after': past }), 2000)).toBe(0);
    });

    test('没有 Retry-After 时用 x-ratelimit-reset 换算，超过上限就不等', () => {
        const soon = String(Math.floor(Date.now() / 1000) + 2);
        expect(rateLimitRetryDelay(limitResponse('', 403, { 'x-ratelimit-reset': soon }), 2000)).toBeLessThanOrEqual(
            2000
        );

        const later = String(Math.floor(Date.now() / 1000) + 3600);
        expect(rateLimitRetryDelay(limitResponse('', 403, { 'x-ratelimit-reset': later }), 2000)).toBeNull();
    });

    test('都没有时退回调用方给的间隔，且带 ±20% 抖动', () => {
        // 不加抖动的话，同一刻撞上限流的所有客户端会在同一秒同步重试，把拥塞再放大一轮
        const delays = Array.from({ length: 20 }, () => rateLimitRetryDelay(limitResponse('', 429), 5000));
        for (const delay of delays) {
            expect(delay).toBeGreaterThanOrEqual(4000);
            expect(delay).toBeLessThanOrEqual(6000);
        }
        expect(new Set(delays).size).toBeGreaterThan(1);
    });

    test('服务端给的 Retry-After 不加抖动：照它说的等', () => {
        expect(rateLimitRetryDelay(limitResponse('', 429, { 'retry-after': '5' }), 2000)).toBe(5000);
    });

    test('服务端要求等太久（超过上限）时返回 null', () => {
        const tooLong = String(Math.ceil((MAX_RATE_LIMIT_RETRY_DELAY_MS + 1000) / 1000));
        expect(rateLimitRetryDelay(limitResponse('', 429, { 'retry-after': tooLong }), 2000)).toBeNull();
    });
});

describe('fetchWithRateLimitRetry', () => {
    test('分钟级限流退避后重试，成功后原样返回响应', async () => {
        const fetchOnce = jest
            .fn<() => Promise<Response>>()
            .mockResolvedValueOnce(limitResponse('Threshold: 50 times per user per Minute.'))
            .mockResolvedValueOnce(archive());

        const response = await fetchWithRateLimitRetry(fetchOnce, NO_WAIT);

        expect(response.status).toBe(200);
        expect(fetchOnce).toHaveBeenCalledTimes(2);
    });

    test('小时级限流不退避，直接抛带档位的错误', async () => {
        const fetchOnce = jest
            .fn<() => Promise<Response>>()
            .mockResolvedValue(limitResponse('Threshold: 10W times per user per hour.'));

        await expect(fetchWithRateLimitRetry(fetchOnce, NO_WAIT)).rejects.toMatchObject({
            name: 'RateLimitedError',
            scope: 'hour'
        });
        expect(fetchOnce).toHaveBeenCalledTimes(1);
    });

    test('body 没说档位但重置时间以小时计时，同样按重档上报', async () => {
        const resetAt = String(Math.floor(Date.now() / 1000) + 3600);
        // 每次调用都造新响应：Response 的 body 只能读一次，复用会让第二次判定读到空串
        const fetchOnce = jest.fn<() => Promise<Response>>().mockImplementation(async () =>
            limitResponse('{"message":"API rate limit exceeded"}', 403, {
                // GitHub 的真实形态：remaining 归零 + 重置时间，body 里没有档位
                'x-ratelimit-remaining': '0',
                'x-ratelimit-reset': resetAt
            })
        );

        await expect(fetchWithRateLimitRetry(fetchOnce, NO_WAIT)).rejects.toMatchObject({
            name: 'RateLimitedError',
            scope: 'hour'
        });
        // 等不起就不等：重置时间远超上限，不打第二轮
        expect(fetchOnce).toHaveBeenCalledTimes(1);
    });

    test('退避次数用尽后按最后认出的档位上报', async () => {
        const fetchOnce = jest
            .fn<() => Promise<Response>>()
            .mockImplementation(async () => limitResponse('Threshold: 50 times per user per Minute.'));

        await expect(fetchWithRateLimitRetry(fetchOnce, [0])).rejects.toBeInstanceOf(RateLimitedError);
        expect(fetchOnce).toHaveBeenCalledTimes(2);
    });

    test('非限流响应立即返回，不重试也不读 body', async () => {
        const response = limitResponse('', 500);
        const fetchOnce = jest.fn<() => Promise<Response>>().mockResolvedValue(response);

        await expect(fetchWithRateLimitRetry(fetchOnce, NO_WAIT)).resolves.toBe(response);
        expect(fetchOnce).toHaveBeenCalledTimes(1);
    });
});
