import { afterEach, describe, expect, test } from '@jest/globals';
import { ModelInstance } from '../../../main/utils/setting.js';
import { OpenAIAdapter } from '../../../main/aikernel/adapters/openai.js';
import { AbstractPlatform, setPlatform, type PlatformFetchOptions } from '../../../platforms/base.js';

class FixedResponsePlatform extends AbstractPlatform {
    constructor(
        private readonly responseFactory: () => Response,
        readonly urls: string[] = []
    ) {
        super();
    }

    getName(): string {
        return 'fixed-response-verify-test';
    }

    getEffectiveWorkspace(): string {
        return process.cwd();
    }

    async initPlatformHarness(): Promise<void> {}

    async fetch(input: string | URL, init?: RequestInit, options?: PlatformFetchOptions): Promise<Response> {
        const url = input instanceof URL ? input.href : input;
        this.urls.push(url);
        void init;
        void options;
        return this.responseFactory();
    }
}

class IdlePlatform extends FixedResponsePlatform {
    constructor() {
        super(() => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
    }
}

function model(): ModelInstance {
    return new ModelInstance('local-model', 'http://127.0.0.1:9/v1', 'test-key', true);
}

function chatCompletionBody(): string {
    return JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }]
    });
}

afterEach(() => {
    setPlatform(new IdlePlatform());
});

describe('OpenAIAdapter.verify mislabelled content-type tolerance', () => {
    test('verify passes when a JSON body is labelled text/event-stream', async () => {
        setPlatform(
            new FixedResponsePlatform(
                () =>
                    new Response(chatCompletionBody(), {
                        status: 200,
                        headers: { 'content-type': 'text/event-stream' }
                    })
            )
        );

        await expect(new OpenAIAdapter(model()).verify()).resolves.toBeUndefined();
    });

    test('verify passes when the event-stream header carries a charset parameter', async () => {
        setPlatform(
            new FixedResponsePlatform(
                () =>
                    new Response(chatCompletionBody(), {
                        status: 200,
                        headers: { 'content-type': 'text/event-stream; charset=utf-8' }
                    })
            )
        );

        await expect(new OpenAIAdapter(model()).verify()).resolves.toBeUndefined();
    });

    test('verify fails when a JSON string body comes with another non-JSON content type', async () => {
        setPlatform(
            new FixedResponsePlatform(
                () => new Response(chatCompletionBody(), { status: 200, headers: { 'content-type': 'text/plain' } })
            )
        );

        await expect(new OpenAIAdapter(model()).verify()).rejects.toThrow('模型返回结果异常');
    });

    test('verify still passes for a regular application/json response', async () => {
        setPlatform(
            new FixedResponsePlatform(
                () =>
                    new Response(chatCompletionBody(), { status: 200, headers: { 'content-type': 'application/json' } })
            )
        );

        await expect(new OpenAIAdapter(model()).verify()).resolves.toBeUndefined();
    });

    test('verify fails when the string body is JSON without choices', async () => {
        setPlatform(
            new FixedResponsePlatform(
                () =>
                    new Response(JSON.stringify({ error: { message: 'boom' } }), {
                        status: 200,
                        headers: { 'content-type': 'text/event-stream' }
                    })
            )
        );

        await expect(new OpenAIAdapter(model()).verify()).rejects.toThrow('模型返回结果异常');
    });

    test('verify fails when the string body is not JSON', async () => {
        setPlatform(
            new FixedResponsePlatform(
                () =>
                    new Response('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n', {
                        status: 200,
                        headers: { 'content-type': 'text/event-stream' }
                    })
            )
        );

        await expect(new OpenAIAdapter(model()).verify()).rejects.toThrow('模型返回结果异常');
    });
});
