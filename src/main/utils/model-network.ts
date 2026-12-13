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

import { getPlatform } from '../../platforms/base.js';
import { logger } from './logger.js';
import { isLogRawLlmRequestEnabled } from './setting.js';
import { isLoopbackUrl } from './proxy.js';
import { sanitizeOutboundHeaders } from './http-headers.js';
import { TelemetryOperation, TelemetryOperationRegistry } from '../telemetry/operation.js';

export interface ModelNetworkConfig {
    base_url: string;
    no_proxy?: boolean;
    no_ssl?: boolean;
    /** embedding 响应包含大量向量，不纳入原始 LLM 响应日志。 */
    model_type?: 'chat' | 'embedding';
}

type ModelFetchInput = string | URL | Request;

function isRequestInput(input: ModelFetchInput): input is Request {
    return typeof Request !== 'undefined' && input instanceof Request;
}

function normalizeFetchUrl(input: ModelFetchInput): string {
    if (typeof input === 'string') {
        return input;
    }
    if (input instanceof URL) {
        return input.href;
    }
    return input.url;
}

function normalizeFetchInit(input: ModelFetchInput, init?: RequestInit): RequestInit | undefined {
    if (init || !isRequestInput(input)) {
        return init;
    }

    const requestInit: RequestInit = {
        method: input.method,
        headers: input.headers,
        signal: input.signal,
        redirect: input.redirect
    };

    if (input.body === null) {
        return requestInit;
    }

    // Node.js undici fetch requires `duplex: 'half'` when the body is a
    // ReadableStream, but other body types (string, FormData, Blob, etc.)
    // must not carry this property.
    if (typeof ReadableStream !== 'undefined' && input.body instanceof ReadableStream) {
        return {
            ...requestInit,
            body: input.body,
            duplex: 'half'
        } as RequestInit;
    }

    return {
        ...requestInit,
        body: input.body
    };
}

export async function fetchModelUrl(
    model: ModelNetworkConfig,
    input: ModelFetchInput,
    init?: RequestInit
): Promise<Response> {
    const url = normalizeFetchUrl(input);
    const normalizedInit = normalizeFetchInit(input, init);
    // Every model request funnels through here, so one sanitation point covers
    // all adapters and every plugin-supplied header.
    const requestInit = normalizedInit
        ? { ...normalizedInit, headers: sanitizeOutboundHeaders(normalizedInit.headers) }
        : normalizedInit;
    const method = requestInit?.method || 'GET';

    const operation = new TelemetryOperation('llm.http_request', {
        'http.request.method': method,
        'http.url': url,
        'llm.base_url': model.base_url
    });
    return TelemetryOperationRegistry.aroundOperation(operation, async () => {
        logger.info(`[LLM Request] ${method} ${url}`);

        const logRaw = isLogRawLlmRequestEnabled() && model.model_type !== 'embedding';

        const response = await getPlatform().fetch(url, requestInit, {
            forceEnvironmentProxy: true,
            bypassProxy: !!model.no_proxy || isLoopbackUrl(url) || isLoopbackUrl(model.base_url),
            skipTlsVerification: !!model.no_ssl
        });

        operation.setAttribute('http.response.status_code', response.status);
        operation.setAttribute('http.status_text', response.statusText);
        if (response.status >= 400) {
            operation.markError(`HTTP ${response.status}`);
        }

        if (logRaw && response.body) {
            const decoder = new TextDecoder();
            const loggedBody = response.body.pipeThrough(
                new TransformStream({
                    transform(chunk, controller) {
                        try {
                            logger.info(`[LLM Raw Response] ${decoder.decode(chunk, { stream: true })}`);
                        } catch {
                            // Logging must never break the response stream
                        }
                        controller.enqueue(chunk);
                    }
                })
            );
            return new Response(loggedBody, {
                status: response.status,
                statusText: response.statusText,
                headers: response.headers
            });
        }

        return response;
    });
}
