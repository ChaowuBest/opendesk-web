import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import McpMgrWorker from '../../../main/applications/mcpmgr/worker.js';
import type { McpServerConfig } from '../../../main/applications/mcpmgr/common.js';
import { setPlatform } from '../../../platforms/base.js';
import { CliPlatform } from '../../../platforms/cli.js';

describe('mcpmgr worker: 用户配置的非法请求头', () => {
    let server: http.Server;
    let url: string;
    let received: http.IncomingHttpHeaders[];

    beforeEach(async () => {
        setPlatform(new CliPlatform());
        received = [];
        server = http.createServer((request, response) => {
            received.push(request.headers);
            request.resume();
            if (request.method === 'GET') {
                response.writeHead(200, { 'content-type': 'text/event-stream' });
                response.write('event: endpoint\ndata: /messages\n\n');
                return;
            }
            response.writeHead(202).end();
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    });

    afterEach(async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    // SDK 在调用注入的 fetch 之前就会构造 Headers，只在平台层清洗拦不住这里的异常
    test.each(['sse', 'streamableHttp'] as const)('%s 丢弃非法头后仍能完成收发', async (transportType) => {
        const worker = new McpMgrWorker('mcpmgr', '/tmp/opendesk-test', null);
        const config: McpServerConfig = {
            id: 'mcp_headers',
            name: 'headers',
            transport: transportType,
            enabled: true,
            url,
            headers: { Authorization: 'Bearer key', '⛄': 'snow', 中文名: 'v', 'x-title': '排查预警' }
        };
        const transport = (worker as any).createTransport(config);

        try {
            await transport.start();
            await transport.send({ jsonrpc: '2.0', method: 'notifications/progress' });
        } finally {
            await transport.close();
        }

        expect(received.length).toBeGreaterThan(0);
        for (const headers of received) {
            expect(headers.authorization).toBe('Bearer key');
            expect(headers['x-title']).toBeDefined();
        }
    });
});
