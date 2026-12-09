import { jest } from '@jest/globals';
import iconv from 'iconv-lite';

const pageUrl = 'https://example.test/beijing/';
const articleUrl = 'https://example.test/beijing/news/123.html';
const jinaUrl = `https://r.jina.ai/${pageUrl}`;
const fetchMock = jest.fn<(url: string, init?: RequestInit) => Promise<Response>>();

jest.unstable_mockModule('../../../platforms/base.js', () => ({
    getPlatform: () => ({ getName: () => 'cli', fetch: fetchMock })
}));

const { WebFetchTool } = await import('../../../main/applications/search/tools/webfetch.js');

function htmlResponse(body: BodyInit | null, status = 200, contentType = 'text/html'): Response {
    return new Response(body, { status, headers: { 'Content-Type': contentType } });
}

function articleHtml(title: string, meta = ''): string {
    const paragraphs = Array.from(
        { length: 18 },
        (_, index) => `<p>第 ${index + 1} 条，北京文化新闻发布了新的报道，城市活动和社区项目将在本周继续。</p>`
    ).join('');
    return `<html><head>${meta}<title>${title}</title></head>
        <body><main><article><h1>${title}</h1><p><a href="${articleUrl}">${title}</a></p>${paragraphs}</article></main></body></html>`;
}

function shortHtml(title: string): string {
    return `<html><head><title>${title}</title><meta name="description" content="北京市新闻摘要"></head>
        <body><p>今日新闻</p></body></html>`;
}

function requestUrls(): string[] {
    return fetchMock.mock.calls.map(([url]) => url);
}

describe('WebFetch 网页获取', () => {
    beforeEach(() => {
        fetchMock.mockReset();
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    test.each([
        { encoding: 'gbk', contentType: 'text/html; charset="GBK"', meta: '', title: '北京今日新闻' },
        { encoding: 'gb2312', contentType: 'text/html', meta: '<meta charset="gb2312">', title: '北京今日新闻' },
        {
            encoding: 'gb18030',
            contentType: 'text/html',
            meta: '<META CONTENT="text/html; charset=gb18030" HTTP-EQUIV="Content-Type">',
            title: '北京今日新闻：𠮷祥剧场'
        },
        { encoding: 'utf8', contentType: 'text/html', meta: '', title: '北京今日新闻' }
    ])('用页面声明的 $encoding 解码标题和正文，保留文章链接', async ({ encoding, contentType, meta, title }) => {
        const bytes = new Uint8Array(iconv.encode(articleHtml(title, meta), encoding));
        fetchMock.mockResolvedValueOnce(htmlResponse(bytes, 200, contentType));

        const result = await new WebFetchTool().execute({ url: pageUrl });

        expect(result.status).toBe('success');
        expect(result.result).toContain(`[${title}](${articleUrl})`);
        expect(result.result).toContain('北京文化新闻发布了新的报道');
        expect(requestUrls()).toEqual([pageUrl]);
    });

    test('HTTP 响应头的有效字符集优先于 HTML 声明', async () => {
        const title = '北京今日新闻';
        const bytes = new Uint8Array(iconv.encode(articleHtml(title, '<meta charset="utf-8">'), 'gbk'));
        fetchMock.mockResolvedValueOnce(htmlResponse(bytes, 200, 'text/html; charset="gbk"'));

        const result = await new WebFetchTool().execute({ url: pageUrl });

        expect(result.status).toBe('success');
        expect(result.result).toContain(`[${title}](${articleUrl})`);
    });

    test('首次下载的网页可以用于 Meta 回退，无需再次请求原站', async () => {
        fetchMock.mockImplementation(async (url) =>
            url === jinaUrl ? new Response(null, { status: 503 }) : htmlResponse(shortHtml('北京今日新闻'))
        );

        const result = await new WebFetchTool().execute({ url: pageUrl });

        expect(result.status).toBe('success');
        expect(result.result).toContain('# 北京今日新闻');
        expect(result.result).toContain('北京市新闻摘要');
        expect(requestUrls()).toEqual([pageUrl, jinaUrl]);
    });

    test('首次下载没有拿到页面时，仍可重新请求原站以提取 Meta', async () => {
        const networkError = Object.assign(new Error('Name resolution failed'), { code: 'ENOTFOUND' });
        fetchMock
            .mockRejectedValueOnce(networkError)
            .mockResolvedValueOnce(new Response(null, { status: 503 }))
            .mockResolvedValueOnce(htmlResponse(shortHtml('北京今日新闻')));

        const result = await new WebFetchTool().execute({ url: pageUrl });

        expect(result.status).toBe('success');
        expect(result.result).toContain('# 北京今日新闻');
        expect(requestUrls()).toEqual([pageUrl, jinaUrl, pageUrl]);
    });

    test.each([
        [403, '403 Forbidden'],
        [404, '页面不存在']
    ])('HTTP %i 的错误页以失败和状态码返回', async (status, title) => {
        fetchMock.mockImplementation(async (url) =>
            url === jinaUrl ? new Response(null, { status: 503 }) : htmlResponse(shortHtml(title), status)
        );

        const result = await new WebFetchTool().execute({ url: pageUrl });

        expect(result.status).toBe('error');
        expect(result.result).toContain(`HTTP ${status}`);
        expect(requestUrls()).toEqual([pageUrl, jinaUrl]);
    });

    test('每次工具调用独立记录原站的 HTTP 状态', async () => {
        const tool = new WebFetchTool();
        const anotherUrl = 'https://another.example.test/';
        const networkError = Object.assign(new Error('Name resolution failed'), { code: 'ENOTFOUND' });
        fetchMock.mockImplementation(async (url) => {
            if (url === pageUrl) return htmlResponse(shortHtml('页面不存在'), 404);
            if (url.startsWith('https://r.jina.ai/')) return new Response(null, { status: 503 });
            throw networkError;
        });

        const first = await tool.execute({ url: pageUrl });
        const second = await tool.execute({ url: anotherUrl });

        expect(first.status).toBe('error');
        expect(first.result).toContain('HTTP 404');
        expect(second.status).toBe('error');
        expect(second.result).toContain(anotherUrl);
        expect(second.result).not.toContain('HTTP 404');
    });

    test.each(['403 Forbidden', '中国新闻网-404页面'])('HTTP 200 的错误页标题 %s 仅作为失败线索', async (title) => {
        fetchMock.mockImplementation(async (url) =>
            url === jinaUrl ? new Response(null, { status: 503 }) : htmlResponse(shortHtml(title))
        );

        const result = await new WebFetchTool().execute({ url: pageUrl });

        expect(result.status).toBe('error');
        expect(result.result).toMatch(/错误页|error page/i);
        expect(result.result).not.toMatch(/HTTP (403|404)/);
        expect(requestUrls()).toEqual([pageUrl, jinaUrl]);
    });

    test('HTTP 200 的错误页包含足量可提取文字时，仍提示错误页', async () => {
        const title = '中国新闻网-404页面';
        fetchMock
            .mockResolvedValueOnce(htmlResponse(articleHtml(title)))
            .mockResolvedValueOnce(new Response(null, { status: 503 }));

        const result = await new WebFetchTool().execute({ url: pageUrl });

        expect(result.status).toBe('error');
        expect(result.result).toMatch(/错误页|error page/i);
        expect(result.result).not.toContain('HTTP 404');
        expect(requestUrls()).toEqual([pageUrl, jinaUrl]);
    });

    test('Jina 的响应内报告目标站返回 404 时，继续回退到原网页的有效 Meta', async () => {
        fetchMock
            .mockResolvedValueOnce(htmlResponse(shortHtml('北京今日新闻')))
            .mockResolvedValueOnce(
                new Response('Warning: Target URL returned error 404\n\nMarkdown Content:\n# Not Found')
            );

        const result = await new WebFetchTool().execute({ url: pageUrl });

        expect(result.status).toBe('success');
        expect(result.result).toContain('# 北京今日新闻');
        expect(requestUrls()).toEqual([pageUrl, jinaUrl]);
    });

    test('Jina 的 Markdown 正文可以引用目标站报错文字', async () => {
        const quotedError = 'Target URL returned error 404';
        const markdown = `# 客户端排错文档\n\n${quotedError}\n\n${'遇到上面的提示时，请核对目标地址及页面发布状态。\n'.repeat(30)}`;
        fetchMock.mockResolvedValueOnce(htmlResponse(shortHtml('原页面摘要'))).mockResolvedValueOnce(
            new Response(`Title: 客户端排错文档\n\nMarkdown Content:\n${markdown}`, {
                headers: { 'Content-Type': 'text/markdown' }
            })
        );

        const result = await new WebFetchTool().execute({ url: pageUrl });

        expect(result.status).toBe('success');
        expect(result.result).toContain('# 客户端排错文档');
        expect(result.result).toContain(quotedError);
        expect(requestUrls()).toEqual([pageUrl, jinaUrl]);
    });

    test('原网站拒绝访问时，可以使用 Jina 获取到的有效正文', async () => {
        const text = '北京今日新闻，城市文化活动发布了新的报道。'.repeat(30);
        fetchMock
            .mockResolvedValueOnce(htmlResponse(shortHtml('403 Forbidden'), 403))
            .mockResolvedValueOnce(new Response(text, { headers: { 'Content-Type': 'text/markdown' } }));

        const result = await new WebFetchTool().execute({ url: pageUrl });

        expect(result.status).toBe('success');
        expect(result.result).toContain(text);
        expect(requestUrls()).toEqual([pageUrl, jinaUrl]);
    });

    test('JSON 错误响应保留正文和 HTTP 状态提示', async () => {
        const body = JSON.stringify({ error: '未找到数据' });
        fetchMock.mockResolvedValueOnce(
            new Response(body, { status: 404, headers: { 'Content-Type': 'application/json' } })
        );

        const result = await new WebFetchTool().execute({ url: pageUrl });

        expect(result.status).toBe('success');
        expect(result.result).toContain(body);
        expect(result.result).toContain('HTTP 404');
        expect(requestUrls()).toEqual([pageUrl]);
    });

    test('取得响应头后，正文可在独立的读取超时内完成', async () => {
        const title = '北京今日新闻';
        fetchMock.mockImplementationOnce(async (_url, init) => {
            const signal = init?.signal;
            const body = new ReadableStream({
                start(controller) {
                    const timer = setTimeout(() => {
                        controller.enqueue(new TextEncoder().encode(articleHtml(title)));
                        controller.close();
                    }, 3_000);
                    signal?.addEventListener('abort', () => {
                        clearTimeout(timer);
                        controller.error(signal.reason);
                    });
                }
            });
            return htmlResponse(body);
        });
        fetchMock.mockResolvedValue(new Response(null, { status: 503 }));

        const pending = new WebFetchTool().execute({ url: pageUrl });
        await jest.advanceTimersByTimeAsync(3_000);
        const result = await pending;

        expect(result.status).toBe('success');
        expect(result.result).toContain(`[${title}](${articleUrl})`);
        expect(requestUrls()).toEqual([pageUrl]);
    });

    test('正文读取达到 2 MiB 后取消余下的响应流', async () => {
        const cancel = jest.fn();
        const chunks = [new Uint8Array(2 * 1024 * 1024 - 1).fill(0x41), new Uint8Array([0x41])];
        const pull = jest.fn((controller: ReadableStreamDefaultController) => {
            const chunk = chunks.shift();
            if (chunk) controller.enqueue(chunk);
            else controller.close();
        });
        const body = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
        fetchMock.mockResolvedValueOnce(htmlResponse(body, 200, 'text/plain'));

        const result = await new WebFetchTool().execute({ url: pageUrl });

        expect(result.status).toBe('success');
        expect(result.result).toContain('AAAA');
        expect(pull).toHaveBeenCalledTimes(2);
        expect(cancel).toHaveBeenCalledTimes(1);
        expect(requestUrls()).toEqual([pageUrl]);
    });
});
