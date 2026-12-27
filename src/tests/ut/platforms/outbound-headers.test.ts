import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CliPlatform } from '../../../platforms/cli.js';
import { WorkerPlatform } from '../../../platforms/worker.js';

describe('平台 fetch 出站请求头清洗（真实网络）', () => {
    let server: http.Server;
    let url: string;
    let received: http.IncomingMessage[];

    beforeEach(async () => {
        received = [];
        server = http.createServer((request, response) => {
            received.push(request);
            request.resume();
            response.end('ok');
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    });

    afterEach(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    // bypassProxy 走 node:http 传输，其余走 globalThis.fetch：两者对非法头各有一套校验
    test.each([
        ['CliPlatform / 内置 fetch', () => new CliPlatform(), undefined],
        ['CliPlatform / node:http', () => new CliPlatform(), { bypassProxy: true }],
        ['WorkerPlatform / 无 parentPort 退化路径', () => new WorkerPlatform(), undefined]
    ])('%s：非法头被丢弃后请求仍成功', async (_name, createPlatform, options) => {
        const response = await createPlatform().fetch(
            url,
            { headers: { 'x-kept': 'yes', '⛄': 'snow', 中文名: 'v', 'x-title': '排查预警', 'x-control': 'a\r\nb' } },
            options
        );

        expect(response.status).toBe(200);
        expect(await response.text()).toBe('ok');
        expect(received).toHaveLength(1);
        const { headers, rawHeaders } = received[0];
        expect(headers['x-kept']).toBe('yes');
        expect(headers['x-title']).toBeDefined();
        expect(headers['x-control']).toBe('a b');
        expect(rawHeaders).not.toContain('⛄');
        expect(rawHeaders).not.toContain('中文名');
    });

    test('合法请求头原样透传，重复的同名头不会被合并丢失', async () => {
        await new CliPlatform().fetch(url, {
            headers: [
                ['x-multi', 'a'],
                ['x-multi', 'b']
            ]
        });

        expect(received[0].headers['x-multi']).toBe('a, b');
    });

    test('丢弃非法头时保留其余重复的同名头', async () => {
        await new CliPlatform().fetch(url, {
            headers: [
                ['x-multi', 'a'],
                ['x-multi', 'b'],
                ['⛄', 'snow']
            ]
        });

        expect(received[0].headers['x-multi']).toBe('a, b');
    });

    test.each([
        [{ Authorization: 'Bearer original', ' Authorization ': 'Bearer other' }],
        [{ ' Authorization ': 'Bearer other', Authorization: 'Bearer original' }]
    ])('非法头名不会覆盖合法的认证头（%#）', async (headers) => {
        await new CliPlatform().fetch(url, { headers });

        expect(received[0].headers.authorization).toBe('Bearer original');
    });
});
