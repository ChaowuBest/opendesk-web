import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fetchModelUrl } from '../../../main/utils/model-network.js';
import { getPlatform, setPlatform } from '../../../platforms/base.js';
import { CliPlatform } from '../../../platforms/cli.js';

interface ReceivedRequest {
    headers: http.IncomingHttpHeaders;
    method?: string;
}

async function startServer(): Promise<{ url: string; received: ReceivedRequest[]; close: () => Promise<void> }> {
    const received: ReceivedRequest[] = [];
    const server = http.createServer((request, response) => {
        received.push({ headers: request.headers, method: request.method });
        request.resume();
        request.on('end', () => {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end('{"ok":true}');
        });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return {
        url: `http://127.0.0.1:${port}/v1/messages`,
        received,
        close: () => new Promise<void>((resolve) => server.close(() => resolve()))
    };
}

describe('model request header sanitation over a real socket', () => {
    beforeAll(() => {
        setPlatform(new CliPlatform());
    });

    let server: Awaited<ReturnType<typeof startServer>>;

    beforeEach(async () => {
        server = await startServer();
    });

    afterEach(async () => {
        await server.close();
    });

    test('an emoji header never reaches the wire and the request still succeeds', async () => {
        // The transport itself rejects such a header, which is what used to
        // surface as an uncaught exception. Asserting the guard on the real
        // transport keeps the check honest: it is undici, not the test, that
        // decides the header is unrepresentable.
        // 只断言「被拒绝」：绑定 undici 的具体文案会在运行时升级后假红。
        await expect(getPlatform().fetch(server.url, { headers: { '⛄': 'snow' } })).rejects.toThrow();

        const response = await fetchModelUrl(
            { base_url: server.url, no_proxy: true },
            server.url,
            {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-kept': 'yes',
                    '⛄': 'snow',
                    '中文名': 'v',
                    'x-control': 'a\u0000b\rc'
                },
                body: '{}'
            }
        );

        expect(response.status).toBe(200);
        expect(server.received).toHaveLength(1);
        const received = server.received[0].headers;
        expect(received['x-kept']).toBe('yes');
        expect(received['content-type']).toBe('application/json');
        expect(received['⛄']).toBeUndefined();
        expect(received['中文名']).toBeUndefined();
        // NUL 与 CR 由清洗折叠为空格，服务端收到的是可用的值而不是一次崩溃。
        expect(received['x-control']).toBe('a b c');
    });

    test('keeps ordinary model headers untouched', async () => {
        await fetchModelUrl(
            { base_url: server.url, no_proxy: true },
            server.url,
            { headers: { authorization: 'Bearer key', 'x-trace-id': 'trace-1' } }
        );

        const received = server.received[0].headers;
        expect(received.authorization).toBe('Bearer key');
        expect(received['x-trace-id']).toBe('trace-1');
    });
});
