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

import { MIMEType } from 'node:util';
import { BaseTool, ToolResult } from '../../../aikernel/tool';
import { ToolCall } from '../../../aikernel/messages';
import { Card } from '../../../tui/components/card';
import { statusDisplay, truncText } from '../../../tui/components/toolcall';
import { renderSearchToolCall } from './render';
import { escapeHtml } from '../../../../common/utils/escape.js';
import { t } from '../locale/index.js';
import chalk from 'chalk';
import { z } from 'zod';
import { getPlatform } from '../../../../platforms/base.js';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
import iconv from 'iconv-lite';
import type { ApiAdapter, ApiAdapterContext, FetchResult } from './adapters/apiAdapter.js';
import { GitCodeAdapter } from './adapters/gitCodeAdapter.js';
import { GitHubAdapter } from './adapters/gitHubAdapter.js';

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const HTML_CHARSET_SCAN_BYTES = 1024;
const MAX_OUTPUT_CHARS = 50000;
const FETCH_TIMEOUT_BACKOFF_MS = [2000, 5000, 15000];
const BODY_READ_TIMEOUT_MS = 15000;
const MIN_CONTENT_LENGTH = 500;
const MIN_EXTRACTION_RATIO = 0.01;

/**
 * 域名黑名单：匹配到的域名将直接拒绝抓取，避免在反爬严格的站点上浪费时间。
 * 匹配逻辑：URL 的 hostname 以列表中的某项结尾即命中（支持子域名）。
 */
const BLOCKED_DOMAINS: string[] = ['zhihu.com', 'linkedin.com'];

const DEFAULT_USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BROWSER_HEADERS: Record<string, string> = {
    'User-Agent': DEFAULT_USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    Connection: 'keep-alive',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    'sec-ch-ua': '"Chromium";v="131", "Not_A Brand";v="24"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'Cache-Control': 'max-age=0'
};

const WebFetchArgsSchema = z.object({
    url: z.string().describe('要获取内容的网页URL地址')
});

interface OriginResponse {
    status: number;
    mediaType: string;
    body?: string;
}

type HtmlResult = FetchResult | { errorTitle: string };

function parseContentType(value: string | null): MIMEType | undefined {
    if (!value) return undefined;
    try {
        return new MIMEType(value);
    } catch {
        return undefined;
    }
}

function isHtmlType(mediaType: string): boolean {
    return mediaType === 'text/html' || mediaType === 'application/xhtml+xml';
}

function isTextType(mediaType: string): boolean {
    return (
        mediaType.startsWith('text/') ||
        mediaType.startsWith('application/json') ||
        mediaType.startsWith('application/xml')
    );
}

function decodeHtmlCharset(bytes: Buffer, charset: string | null | undefined, fromMeta = false): string | undefined {
    const label = charset?.trim().toLowerCase();
    if (!label) return undefined;

    try {
        const decoder = new TextDecoder(label);
        // HTML 中的 UTF-16 meta 声明按 UTF-8 处理，真正的 UTF-16 由 BOM 或 HTTP 头声明。
        return fromMeta && decoder.encoding.startsWith('utf-16')
            ? new TextDecoder().decode(bytes)
            : decoder.decode(bytes);
    } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        // 小 ICU 的 Node 运行时也需要能读取这三类中文网页编码。
        if (label === 'gbk' || label === 'gb2312' || label === 'gb18030') {
            return iconv.decode(bytes, label);
        }
        return undefined;
    }
}

function decodeHtml(bytes: Buffer, headerCharset?: string | null): string {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder().decode(bytes);

    const headerText = decodeHtmlCharset(bytes, headerCharset);
    if (headerText !== undefined) return headerText;

    // 编码声明使用 ASCII。只探测页首，避免扫描正文或为其他文本类型解析 HTML。
    const { document } = parseHTML(bytes.toString('latin1', 0, HTML_CHARSET_SCAN_BYTES));
    for (const meta of document.querySelectorAll('meta')) {
        const attrs = new Map(Array.from(meta.attributes, ({ name, value }) => [name.toLowerCase(), value]));
        const charset =
            attrs.get('charset') ??
            (attrs.get('http-equiv')?.trim().toLowerCase() === 'content-type'
                ? parseContentType(attrs.get('content') ?? null)?.params.get('charset')
                : undefined);
        const text = decodeHtmlCharset(bytes, charset, true);
        if (text !== undefined) return text;
    }
    return new TextDecoder().decode(bytes);
}

function getErrorPageTitle(title?: string): string | undefined {
    // 某些站点以 HTTP 200 返回错误模板。只匹配常见错误标题或站名后的错误页标记。
    if (title && /(?:^|[-–—|_])\s*(?:403\s+Forbidden|404\s*(?:Not Found|页面))$/i.test(title)) return title;
    return undefined;
}

export class WebFetchTool extends BaseTool<typeof WebFetchArgsSchema> {
    private turndownService: TurndownService;
    private readonly apiAdapters: ApiAdapter[] = [new GitCodeAdapter(), new GitHubAdapter()];
    private readonly adapterContext: ApiAdapterContext;
    /** 当纯 HTTP 请求无法抓取完整内容时，根据平台给出下一步建议 */
    private get contentUnavailableHint(): string {
        return getPlatform().getName() === 'electron'
            ? t('search.webfetch.useBrowser')
            : t('search.webfetch.httpOnlyUnavailable');
    }

    constructor() {
        super(
            'webFetch',
            '从指定URL获取网页内容，并将其转换为结构化的Markdown格式返回。适用于阅读网页文章、文档、博客等场景',
            WebFetchArgsSchema,
            'search.webfetch.name',
            { 'zh-CN': '网页获取', 'en-US': 'Web Fetch' }
        );

        this.turndownService = this.createTurndownService();
        this.adapterContext = {
            fetch: (url, headers, onRetry) => this.doFetch(url, headers, onRetry),
            readBody: (response) => this.readResponseBody(response),
            truncate: (text) => this.truncate(text)
        };
        this.setUniversalExecutor(this.fetchPageUniversal.bind(this));
    }

    async renderToolCall(toolcall: ToolCall): Promise<string | undefined> {
        const url = toolcall.args_object?.['url'] as string | undefined;
        const base = renderSearchToolCall({
            icon: 'fas fa-globe',
            title: t('search.webfetch.name'),
            toolcall,
            query: url,
            resultCountExtractor: (result) => {
                const chars = result.length;
                return t(chars === 1 ? 'search.webfetch.charCountOne' : 'search.webfetch.charCount', {
                    count: chars.toLocaleString()
                });
            }
        });

        // running 且有进度文本时，追加到展示中
        if (toolcall.status === 'running' && toolcall.result) {
            return base.replace(
                '</div>',
                `<span class="truncate text-xs text-slate-500 ml-1">${escapeHtml(this.formatProgress(toolcall.result))}</span></div>`
            );
        }

        return base;
    }

    private formatProgress(progress: string): string {
        if (progress === '⏳ 正在直接获取页面…') return t('search.webfetch.direct');
        if (progress === '⏳ 正在提取 Meta 标签信息…') return t('search.webfetch.extractMeta');
        const fetching = /^⏳ 正在通过 (.+) 获取…$/.exec(progress);
        if (fetching) return t('search.webfetch.fetchingVia', { name: fetching[1] });
        const directRetry = /^⏳ 正在重试直接获取 \(第(\d+)次\)…$/.exec(progress);
        if (directRetry) return t('search.webfetch.directRetry', { attempt: directRetry[1] });
        const retry = /^⏳ 正在重试 (.+) \(第(\d+)次\)…$/.exec(progress);
        if (!retry) return progress;
        const [, name, attempt] = retry;
        if (name === 'Meta 提取') return t('search.webfetch.retryMeta', { attempt });
        return t('search.webfetch.retryVia', { name, attempt });
    }

    renderToolCallCli(toolcall: ToolCall, width: number): string[] | undefined {
        const url = toolcall.args_object?.['url'];
        const body: string[] = [];

        if (url) {
            body.push(chalk.underline.blueBright(truncText(String(url), width - 8)));
        }

        if (toolcall.status === 'running') {
            if (toolcall.result) {
                body.push(chalk.dim(`  ${toolcall.result}`));
            } else {
                body.push(chalk.dim('  ⏳ 正在获取…'));
            }
        } else if (toolcall.status === 'success' && toolcall.result) {
            const chars = toolcall.result.length;
            const strategyMatch = toolcall.result.match(/\*\*获取方式\*\*:\s*(.+)/);
            const strategy = strategyMatch ? strategyMatch[1].trim() : '';
            let info = chalk.dim('  获取到 ') + chalk.white(chars.toLocaleString()) + chalk.dim(' 字符');
            if (strategy) {
                info += chalk.dim(' · ') + chalk.dim(strategy);
            }
            body.push(info);
        } else if (toolcall.status === 'error' && toolcall.result) {
            body.push(chalk.redBright('  ' + truncText(toolcall.result, width - 10)));
        }

        return new Card({
            icon: '🔍',
            title: '网页获取',
            status: statusDisplay(toolcall.status),
            body
        }).render(width);
    }

    // ───────────────────── Turndown 配置 ─────────────────────

    private createTurndownService(): TurndownService {
        const service = new TurndownService({
            headingStyle: 'atx',
            codeBlockStyle: 'fenced',
            bulletListMarker: '-',
            strongDelimiter: '**',
            emDelimiter: '_'
        });

        service.remove(['script', 'style', 'noscript', 'iframe', 'object', 'embed']);
        service.keep(['table', 'thead', 'tbody', 'tr', 'th', 'td']);

        service.addRule('cleanImage', {
            filter: 'img',
            replacement: (_content, node) => {
                const el = node as unknown as HTMLImageElement;
                const alt = el.getAttribute('alt') || '';
                const src = el.getAttribute('src') || '';
                if (!src) return '';
                return `![${alt}](${src})`;
            }
        });

        service.addRule('cleanLink', {
            filter: 'a',
            replacement: (content, node) => {
                const el = node as unknown as HTMLAnchorElement;
                const href = el.getAttribute('href') || '';
                const trimmed = content.trim();
                if (!href || !trimmed) return trimmed;
                if (href.startsWith('javascript:') || href === '#') return trimmed;
                return `[${trimmed}](${href})`;
            }
        });

        return service;
    }

    // ───────────────────── 主入口 ─────────────────────

    private async fetchPageUniversal(args: z.output<typeof WebFetchArgsSchema>, result: ToolResult): Promise<void> {
        const { url } = args;

        let parsedUrl: URL;
        try {
            parsedUrl = new URL(url);
        } catch {
            throw new Error(`无效的URL: ${url}`);
        }

        if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
            throw new Error(`不支持的协议: ${parsedUrl.protocol}，仅支持 http 和 https`);
        }

        const hostname = parsedUrl.hostname.toLowerCase();
        const blockedDomain = BLOCKED_DOMAINS.find((d) => hostname === d || hostname.endsWith('.' + d));
        if (blockedDomain) {
            throw new Error(
                `域名 ${blockedDomain} 在黑名单中，不支持对该网站进行抓取。` +
                    '该网站具有严格的反爬虫策略，抓取将无法获取有效内容。' +
                    '请尝试从其他来源获取相关信息。'
            );
        }

        // 策略0: API 适配器（针对纯 SPA 站点，通过 REST API 获取结构化数据）
        for (const adapter of this.apiAdapters) {
            if (!adapter.canHandle(url)) continue;
            result.updateResult(`⏳ 正在通过 ${adapter.name} 获取…`);
            const apiResult = await adapter.fetch(url, this.adapterContext, (attempt) => {
                result.updateResult(`⏳ 正在重试 ${adapter.name} (第${attempt}次)…`);
            });
            if (apiResult) {
                result.updateResult(this.formatOutput(url, apiResult));
                return;
            }
        }

        // 策略1: 直接获取 + Readability 提取
        result.updateResult('⏳ 正在直接获取页面…');
        const origin = await this.tryFetchOrigin(url, (attempt) => {
            result.updateResult(`⏳ 正在重试直接获取 (第${attempt}次)…`);
        });
        const directResult = this.extractDirectResult(origin);
        if (directResult && 'content' in directResult) {
            result.updateResult(this.formatOutput(url, directResult));
            return;
        }
        // 策略2: 通过 Jina Reader 获取（免费无需 Key 的在线解析服务，可处理 SPA 和部分反爬页面）
        result.updateResult('⏳ 正在通过 Jina Reader 获取…');
        const jinaResult = await this.tryJinaReader(url, (attempt) => {
            result.updateResult(`⏳ 正在重试 Jina Reader (第${attempt}次)…`);
        });
        if (jinaResult && 'content' in jinaResult) {
            result.updateResult(this.formatOutput(url, jinaResult));
            return;
        }

        // 策略3: 回退到直接获取的 meta 标签信息
        result.updateResult('⏳ 正在提取 Meta 标签信息…');
        // 重新请求仅用于首次未读到内容的情况。已知的 HTTP 错误交由 Jina 恢复或明确报错。
        const metaPage =
            !origin || (!origin.body && origin.status < 400)
                ? await this.tryFetchOrigin(url, (attempt) => {
                      result.updateResult(t('search.webfetch.retryMeta', { attempt }));
                  })
                : origin;
        const metaResult =
            directResult ??
            (metaPage?.body && isHtmlType(metaPage.mediaType) ? this.tryMetaExtraction(metaPage.body) : null);
        if (metaResult && 'content' in metaResult) {
            result.updateResult(this.formatOutput(url, metaResult));
            return;
        }

        const reasons: string[] = [];
        const httpErrorStatus = [metaPage?.status, jinaResult?.httpStatus].find(
            (status) => status !== undefined && status >= 400
        );
        if (httpErrorStatus !== undefined) {
            reasons.push(t('search.webfetch.httpError', { status: httpErrorStatus }));
        }
        if (metaResult && 'errorTitle' in metaResult) {
            reasons.push(t('search.webfetch.errorPageTitle', { title: metaResult.errorTitle }));
        }
        reasons.push(
            t('search.webfetch.possibleBotProtection'),
            t('search.webfetch.possibleDynamicPage'),
            t('search.webfetch.possibleLogin')
        );
        if (getPlatform().getName() === 'electron') {
            reasons.push(`💡 ${this.contentUnavailableHint}`);
        }

        throw new Error(
            [t('search.webfetch.unavailable', { url }), ...reasons.map((reason, i) => `${i + 1}. ${reason}`)].join('\n')
        );
    }

    // ───────────────────── 策略1: 直接获取 ─────────────────────

    private async tryFetchOrigin(
        url: string,
        onRetry?: (attempt: number, reason: string) => void
    ): Promise<OriginResponse | undefined> {
        let origin: OriginResponse | undefined;
        try {
            const response = await this.doFetch(url, BROWSER_HEADERS, onRetry);
            const contentType = parseContentType(response.headers.get('content-type'));
            const mediaType = contentType?.essence ?? '';
            origin = { status: response.status, mediaType };

            // 对于非 HTML 的文本类型（JSON/XML/plain text），不要求 200 状态码，
            // 因为 API 端点常用 4xx/5xx 返回有意义的错误信息（如错误 JSON）
            if (!response.ok && (isHtmlType(mediaType) || !isTextType(mediaType))) {
                void response.body?.cancel().catch(() => {});
                return origin;
            }

            origin.body = await this.readResponseBody(response, contentType);
        } catch {
            // 即使响应体读取失败，也保留响应头已经给出的 HTTP 状态。
        }
        return origin;
    }

    private extractDirectResult(origin: OriginResponse | undefined): HtmlResult | null {
        if (!origin?.body) return null;
        const { body, mediaType, status } = origin;
        if (!isHtmlType(mediaType)) {
            if (body.trim().length === 0) return null;
            if (mediaType === 'text/markdown') {
                return { content: this.truncate(body), strategy: 'Markdown by server', httpStatus: status };
            }
            const strategy = !isTextType(mediaType)
                ? '纯文本'
                : status < 400
                  ? '文本内容'
                  : `文本内容 (HTTP ${status})`;
            return { content: this.truncate(body), strategy, httpStatus: status };
        }

        if (body.length < 50 || this.isAntiBot(body)) return null;
        try {
            const { document } = parseHTML(body);
            const errorTitle = getErrorPageTitle(document.querySelector('title')?.textContent?.trim());
            if (errorTitle) return { errorTitle };

            // HTML → Readability → Markdown
            const markdown = this.htmlToMarkdown(body, document);
            if (!markdown || markdown.length < MIN_CONTENT_LENGTH) {
                return null;
            }

            // 检测 SPA 骨架：HTML 很大但提取出的内容极少（如 632KB HTML → 236字符 Markdown）。
            // 但如果 Readability 提取出了足够多的有效文本（>= 1500 字符），即使比例低也信任其结果，
            // 因为 Next.js 等框架会在 HTML 中嵌入大量 JS/JSON 数据导致比例虚低。
            const extractionRatio = markdown.length / body.length;
            if (extractionRatio < MIN_EXTRACTION_RATIO && body.length > 10000 && markdown.length < 1500) {
                return null;
            }

            return { content: markdown, strategy: '直接获取', httpStatus: status };
        } catch {
            return null;
        }
    }

    // ───────────────────── 策略2: Jina Reader ─────────────────────

    private async tryJinaReader(
        url: string,
        onRetry?: (attempt: number, reason: string) => void
    ): Promise<FetchResult | { httpStatus: number } | null> {
        try {
            const jinaUrl = `https://r.jina.ai/${url}`;
            const response = await this.doFetch(
                jinaUrl,
                {
                    Accept: 'text/markdown',
                    'User-Agent': DEFAULT_USER_AGENT
                },
                onRetry
            );

            if (!response.ok) {
                void response.body?.cancel().catch(() => {});
                return null;
            }

            const text = await this.readResponseBody(response);
            if (!text || text.trim().length === 0) {
                return null;
            }

            // Jina 自身可能返回 200，但正文前的警告行报告的是目标页面的状态。
            const markdownStart = text.search(/^Markdown Content:/im);
            const metadata = markdownStart < 0 ? text : text.slice(0, markdownStart);
            const httpErrorMatch = metadata.match(/^(?:Warning:[ \t]*)?Target URL returned error ([45]\d{2})\b/im);
            if (httpErrorMatch) {
                return { httpStatus: Number(httpErrorMatch[1]) };
            }
            // Jina Reader 在遇到反爬时会返回 Warning + 挑战页内容，检测并丢弃
            if (metadata.includes('requiring CAPTCHA')) {
                return null;
            }

            if (text.length < MIN_CONTENT_LENGTH) {
                return null;
            }

            return { content: this.truncate(text), strategy: 'Jina Reader' };
        } catch {
            return null;
        }
    }

    // ───────────────────── 策略3: Meta 标签提取 ─────────────────────

    private tryMetaExtraction(body: string): HtmlResult | null {
        try {
            // 如果整个页面都是反爬虫挑战，meta 信息也没有价值
            if (this.isAntiBot(body)) return null;

            const { document } = parseHTML(body);
            const info: string[] = [];

            const pageTitle = document.querySelector('title')?.textContent?.trim();
            const errorTitle = getErrorPageTitle(pageTitle);
            if (errorTitle) return { errorTitle };
            const title = this.getMeta(document, 'og:title') || pageTitle;
            if (title && !this.isAntiBotTitle(title)) info.push(`# ${title}`);

            const desc = this.getMeta(document, 'og:description') || this.getMetaByName(document, 'description');
            if (desc) info.push(desc);

            const siteName = this.getMeta(document, 'og:site_name');
            if (siteName) info.push(`**站点**: ${siteName}`);

            const ogImage = this.getMeta(document, 'og:image');
            if (ogImage) info.push(`![preview](${ogImage})`);

            const keywords = this.getMetaByName(document, 'keywords');
            if (keywords) info.push(`**关键词**: ${keywords}`);

            if (info.length === 0) return null;

            const content =
                info.join('\n\n') +
                `\n\n---\n_${t('search.webfetch.metaOnly', { hint: this.contentUnavailableHint })}_`;
            return { content, strategy: 'Meta 标签提取' };
        } catch {
            return null;
        }
    }

    // ───────────────────── HTTP 请求 ─────────────────────

    private async doFetch(
        url: string,
        headers: Record<string, string>,
        onRetry?: (attempt: number, reason: string) => void
    ): Promise<Response> {
        let lastError: Error | undefined;

        for (let attempt = 0; attempt < FETCH_TIMEOUT_BACKOFF_MS.length; attempt++) {
            const timeoutMs = FETCH_TIMEOUT_BACKOFF_MS[attempt];
            if (attempt > 0) {
                onRetry?.(attempt, lastError?.message || '');
                await new Promise((r) => setTimeout(r, 1000));
            }

            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            let fallbackTimer: ReturnType<typeof setTimeout> | undefined;

            try {
                // 独立超时兜底：即使 net.fetch() 因内部状态异常忽略 signal，
                // Promise.race 也会在超时后 reject，防止 Promise 永久挂起。
                const fetchPromise = getPlatform().fetch(url, {
                    method: 'GET',
                    redirect: 'follow',
                    headers,
                    signal: controller.signal
                });
                const timeoutPromise = new Promise<never>((_, reject) => {
                    fallbackTimer = setTimeout(() => {
                        controller.abort();
                        reject(new DOMException('Request timed out', 'AbortError'));
                    }, timeoutMs + 500);
                });
                return await Promise.race([fetchPromise, timeoutPromise]);
            } catch (err: any) {
                if (err.name === 'AbortError') {
                    lastError = new Error(`请求超时 (${timeoutMs / 1000}秒)`);
                } else {
                    // 确定性错误（DNS 解析失败、连接拒绝、主机不可达）不重试
                    const causeCode = err.cause?.code || err.code;
                    if (
                        causeCode === 'ENOTFOUND' ||
                        causeCode === 'ECONNREFUSED' ||
                        causeCode === 'EHOSTUNREACH' ||
                        causeCode === 'EAI_AGAIN'
                    ) {
                        throw err;
                    }
                    lastError = err;
                }
            } finally {
                clearTimeout(timer);
                clearTimeout(fallbackTimer);
            }
        }

        throw lastError!;
    }

    private async readResponseBody(response: Response, contentType?: MIMEType): Promise<string> {
        const reader = response.body?.getReader();
        if (!reader) return '';

        // 用 Promise.race 给 body 读取加超时保护。
        // fetch() 返回的 Response 只保证响应头已就绪，body 流可能在之后任意时刻
        // 才到达或永久挂起。对 reader.read() 加独立超时可以防止整条链卡死。
        let bodyTimer: ReturnType<typeof setTimeout> | undefined;
        const bodyTimeout = new Promise<never>((_, reject) => {
            bodyTimer = setTimeout(() => {
                reject(new DOMException('Response body read timed out', 'TimeoutError'));
                void reader.cancel().catch(() => {});
            }, BODY_READ_TIMEOUT_MS);
        });

        const readBody = async (): Promise<Buffer> => {
            try {
                let bytes = Buffer.alloc(0);
                let size = 0;
                while (size < MAX_RESPONSE_BYTES) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    const length = Math.min(value.byteLength, MAX_RESPONSE_BYTES - size);
                    if (size + length > bytes.length) {
                        const capacity = Math.min(MAX_RESPONSE_BYTES, Math.max(8192, bytes.length * 2, size + length));
                        const expanded = Buffer.allocUnsafe(capacity);
                        bytes.copy(expanded, 0, 0, size);
                        bytes = expanded;
                    }
                    bytes.set(value.subarray(0, length), size);
                    size += length;
                }
                if (size === MAX_RESPONSE_BYTES) void reader.cancel().catch(() => {});
                return bytes.subarray(0, size);
            } finally {
                reader.releaseLock();
            }
        };

        try {
            const bytes = await Promise.race([readBody(), bodyTimeout]);
            if (contentType && isHtmlType(contentType.essence)) {
                return decodeHtml(bytes, contentType.params.get('charset'));
            }
            return new TextDecoder().decode(bytes);
        } catch (err) {
            if (err instanceof DOMException && err.name === 'TimeoutError') {
                throw new Error(t('search.webfetch.bodyTimeout', { seconds: BODY_READ_TIMEOUT_MS / 1000 }));
            }
            throw err;
        } finally {
            if (bodyTimer) clearTimeout(bodyTimer);
        }
    }

    // ───────────────────── 反爬检测 ─────────────────────

    private isAntiBot(html: string): boolean {
        const lower = html.toLowerCase();

        // 强指标：明确表示反爬/挑战页面的文本
        const strongIndicators = [
            'just a moment',
            'checking your browser',
            'verify you are human',
            'enable javascript and cookies',
            'cf-browser-verification',
            'ddos-guard',
            'sucuri',
            'incapsula'
        ];
        // 弱指标：常出现在正常页面的 Cloudflare CDN/分析脚本中，单独命中不足以判定反爬
        const weakIndicators = [
            'cf_chl_opt', // Cloudflare 挑战页专用变量
            'managed_checking_msg', // Cloudflare 挑战页提示文本
            '_cf_chl_tk' // Cloudflare 挑战 token
        ];

        const strongHits = strongIndicators.filter((s) => lower.includes(s)).length;
        const weakHits = weakIndicators.filter((s) => lower.includes(s)).length;

        // 需要至少 2 个强指标，或 1 个强指标 + 1 个弱指标
        return strongHits >= 2 || (strongHits >= 1 && weakHits >= 1);
    }

    private isAntiBotTitle(title: string): boolean {
        const lower = title.toLowerCase();
        const bogus = [
            'just a moment',
            'checking your browser',
            'please wait',
            'attention required',
            'access denied',
            'security check',
            'one more step',
            'verify you are human'
        ];
        return bogus.some((s) => lower.includes(s));
    }

    // ───────────────────── HTML → Markdown ─────────────────────

    private htmlToMarkdown(html: string, document: ReturnType<typeof parseHTML>['document']): string {
        // 仅移除不可见元素，让 Readability 自行决定如何处理 nav/header/footer
        for (const tag of ['script', 'style', 'noscript', 'iframe']) {
            document.querySelectorAll(tag).forEach((el: Element) => el.remove());
        }

        const reader = new Readability(document as unknown as Document, {
            charThreshold: 100
        });
        const article = reader.parse();

        let title = '';
        let markdownContent = '';

        if (article && article.content) {
            title = article.title || '';
            markdownContent = this.turndownService.turndown(article.content);

            const meta: string[] = [];
            if (article.byline) meta.push(`**作者**: ${article.byline}`);
            if (article.publishedTime) meta.push(`**发布时间**: ${article.publishedTime}`);
            if (article.excerpt) meta.push(`**摘要**: ${article.excerpt}`);

            if (meta.length > 0) {
                markdownContent = meta.join('\n') + '\n\n---\n\n' + markdownContent;
            }
        }

        // Readability 对非文章页面（搜索结果、列表页等）效果差，内容太少时使用 body fallback
        if (!markdownContent || markdownContent.length < MIN_CONTENT_LENGTH) {
            const fallbackMd = this.bodyFallbackExtraction(html);
            if (fallbackMd && fallbackMd.length > markdownContent.length) {
                markdownContent = fallbackMd;
                if (!title) {
                    const { document: doc } = parseHTML(html);
                    title = doc.querySelector('title')?.textContent?.trim() || '';
                }
            }
        }

        markdownContent = this.cleanMarkdown(markdownContent);

        if (title && !markdownContent.includes(`# ${title}`)) {
            markdownContent = `# ${title}\n\n${markdownContent}`;
        }

        return this.truncate(markdownContent);
    }

    /**
     * 当 Readability 无法有效提取内容时，从 DOM 主容器直接转换。
     * 重新解析 HTML（因 Readability 会修改 DOM），优先取 <main>、#__next 等容器。
     */
    private bodyFallbackExtraction(html: string): string {
        const { document } = parseHTML(html);

        for (const tag of ['script', 'style', 'noscript', 'iframe']) {
            document.querySelectorAll(tag).forEach((el: Element) => el.remove());
        }

        const adSelectors = [
            '.sidebar',
            '.advertisement',
            '.ads',
            '.ad',
            '.cookie-banner',
            '.popup',
            '.modal',
            '[role="complementary"]'
        ];
        for (const sel of adSelectors) {
            try {
                document.querySelectorAll(sel).forEach((el: Element) => el.remove());
            } catch {
                /* linkedom 可能不支持某些选择器 */
            }
        }

        const mainEl =
            document.querySelector('main') ||
            document.querySelector('[role="main"]') ||
            document.querySelector('#__next') ||
            document.querySelector('#app') ||
            document.querySelector('#root') ||
            document.querySelector('body');

        if (!mainEl) return '';

        return this.turndownService.turndown(mainEl.innerHTML);
    }

    // ───────────────────── 工具函数 ─────────────────────

    private getMeta(document: any, property: string): string {
        const el = document.querySelector(`meta[property="${property}"]`);
        return el?.getAttribute('content')?.trim() || '';
    }

    private getMetaByName(document: any, name: string): string {
        const el = document.querySelector(`meta[name="${name}"]`);
        return el?.getAttribute('content')?.trim() || '';
    }

    private cleanMarkdown(md: string): string {
        return md
            .replace(/\n{3,}/g, '\n\n')
            .replace(/^\s+$/gm, '')
            .replace(/\[([^\]]*)\]\(\s*\)/g, '$1')
            .replace(/!\[\]\(\s*\)/g, '')
            .trim();
    }

    private truncate(text: string): string {
        if (text.length <= MAX_OUTPUT_CHARS) return text;
        const truncated = text.slice(0, MAX_OUTPUT_CHARS);
        const lastNewline = truncated.lastIndexOf('\n');
        const cutPoint = lastNewline > MAX_OUTPUT_CHARS * 0.8 ? lastNewline : MAX_OUTPUT_CHARS;
        return truncated.slice(0, cutPoint) + '\n\n---\n[内容已截断，原文共 ' + text.length + ' 个字符]';
    }

    private formatOutput(url: string, result: FetchResult): string {
        let output = `## 网页内容\n`;
        output += `**来源**: ${url}\n`;
        output += `**获取方式**: ${result.strategy}\n`;
        if (result.httpStatus && result.httpStatus >= 400) {
            output += `**注意**: 服务器返回了 HTTP ${result.httpStatus} 状态码，以下内容可能为错误响应\n`;
        }
        output += '\n';
        output += result.content;
        return output;
    }
}
