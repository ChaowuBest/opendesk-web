import { jest } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import {
    CAPSULE_API_KEY,
    CAPSULE_SERVE_PORT,
    CapsuleServer,
    ensureCapsuleBinary,
    getCapsuleBinaryPath,
    mergeModelCapsules,
    type CapsuleFetch
} from '../../../main/applications/modelcapsule/capsule-server.js';
import { ModelCapsuleApplication } from '../../../main/applications/modelcapsule/app.js';
import {
    capsuleDefaultModelField,
    installedModelsToPluginAuthModels,
    MODELCAPSULE_PROVIDER_ID,
    modelCapsuleSettingAlias,
    unregisterModelCapsuleProvider
} from '../../../main/applications/modelcapsule/model-provider.js';
import { modelAuthRegistry } from '../../../main/applications/modelauth/registry.js';
import { ApplicationRegistry } from '../../../main/applications/registry.js';
import { Setting, setCustomOpendeskDirectory } from '../../../main/utils/setting.js';

function makeJsonResponse(
    body: unknown,
    options: { status?: number; headers?: Record<string, string> } = {}
): Response {
    return new Response(JSON.stringify(body), {
        status: options.status ?? 200,
        headers: { 'content-type': 'application/json', ...(options.headers ?? {}) }
    });
}

function makeNdjsonResponse(lines: string[]): Response {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const line of lines) controller.enqueue(encoder.encode(`${line}\n`));
            controller.close();
        }
    });
    return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson' }
    });
}

describe('modelcapsule 模型合并', () => {
    test('合并仓库列表与已安装列表，保留仅已安装的模型', () => {
        const cards = mergeModelCapsules(
            [
                { id: 'bge-m3', name: 'BGE-M3', version: '0.1.0', type: 'embedding', tags: ['检索'], size: 100 },
                { id: 'qwen3-embedding-0.6b', name: 'Qwen3', version: '0.2.1', type: 'embedding' }
            ],
            [
                { id: 'bge-m3', state: 'running' },
                { id: 'legacy-model', name: 'Legacy', type: 'chat', tags: ['对话'] }
            ]
        );
        expect(cards.map((card) => card.id)).toEqual(['bge-m3', 'qwen3-embedding-0.6b', 'legacy-model']);
        expect(cards[0]).toMatchObject({ installed: true, installedState: 'running', version: '0.1.0' });
        expect(cards[1]).toMatchObject({ installed: false });
        expect(cards[1].installedState).toBeUndefined();
        expect(cards[2]).toMatchObject({ installed: true, name: 'Legacy', tags: ['对话'] });
    });

    test('忽略缺少 id 与重复的条目', () => {
        const cards = mergeModelCapsules(
            [{ id: 'a' }, { id: 'a' }, { name: 'no-id' }],
            [{ id: 'a', state: 'idle' }, { state: 'running' }]
        );
        expect(cards).toHaveLength(1);
        expect(cards[0].id).toBe('a');
    });
});

describe('modelcapsule capsule 二进制准备', () => {
    let tempDir: string;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-modelcapsule-'));
    });

    afterEach(() => {
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('二进制路径位于家目录 .modelcapsule/capsule', () => {
        expect(getCapsuleBinaryPath('/home/demo')).toBe('/home/demo/.modelcapsule/capsule');
    });

    test('缺失时创建目录并下载可执行二进制', async () => {
        const binaryPath = path.join(tempDir, '.modelcapsule', 'capsule');
        const fetchImpl = jest.fn<CapsuleFetch>(async () => new Response('binary-bytes', { status: 200 }));
        await ensureCapsuleBinary({ binaryPath, downloadUrl: 'https://example.test/capsule', fetchImpl });
        expect(fetchImpl).toHaveBeenCalledWith('https://example.test/capsule');
        expect(fs.readFileSync(binaryPath, 'utf8')).toBe('binary-bytes');
        if (process.platform !== 'win32') {
            expect(fs.statSync(binaryPath).mode & 0o111).not.toBe(0);
        }
    });

    test('已存在时直接复用，不重复下载', async () => {
        const binaryPath = path.join(tempDir, 'capsule');
        fs.writeFileSync(binaryPath, 'existing');
        const fetchImpl = jest.fn<CapsuleFetch>();
        await ensureCapsuleBinary({ binaryPath, fetchImpl });
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(fs.readFileSync(binaryPath, 'utf8')).toBe('existing');
    });
});

describe('modelcapsule capsule 管理接口', () => {
    test('search 传递关键词并解析列表', async () => {
        const fetchImpl = jest.fn<CapsuleFetch>(async () => makeJsonResponse([{ id: 'bge-m3', name: 'BGE-M3' }]));
        const server = new CapsuleServer({ fetchImpl, port: 19999 });
        const items = await server.search('bge');
        expect(fetchImpl).toHaveBeenCalledWith('http://127.0.0.1:19999/manage/search?keyword=bge', {
            headers: { Authorization: `Bearer ${CAPSULE_API_KEY}` }
        });
        expect(items).toEqual([{ id: 'bge-m3', name: 'BGE-M3' }]);
    });

    test('listInstalled 解析 /v1/models', async () => {
        const fetchImpl = jest.fn<CapsuleFetch>(async () =>
            makeJsonResponse({ object: 'list', data: [{ id: 'bge-m3', state: 'idle' }] })
        );
        const server = new CapsuleServer({ fetchImpl, port: 19999 });
        await expect(server.listInstalled()).resolves.toEqual([{ id: 'bge-m3', state: 'idle' }]);
    });

    test('install 流式解析 NDJSON 并上报进度与终态', async () => {
        const events: Array<Record<string, unknown>> = [];
        const fetchImpl = jest.fn<CapsuleFetch>(async () =>
            makeNdjsonResponse([
                JSON.stringify({ id: 'bge-m3', status: 'installing', phase: 'queued' }),
                JSON.stringify({ id: 'bge-m3', status: 'installing', phase: 'tgz', bytes: 5, total: 10 }),
                JSON.stringify({ id: 'bge-m3', status: 'installed', version: '0.1.0' })
            ])
        );
        const server = new CapsuleServer({ fetchImpl, port: 19999 });
        const result = await server.install('bge-m3', (event) => events.push(event));
        expect(fetchImpl).toHaveBeenCalledWith('http://127.0.0.1:19999/manage/install?capsule-id=bge-m3&stream=1', {
            method: 'POST',
            headers: { Authorization: `Bearer ${CAPSULE_API_KEY}` }
        });
        expect(events).toHaveLength(3);
        expect(events[1]).toMatchObject({ phase: 'tgz', bytes: 5, total: 10 });
        expect(result).toMatchObject({ status: 'installed', version: '0.1.0' });
    });

    test('install 终态 failed 时抛出错误', async () => {
        const fetchImpl = jest.fn<CapsuleFetch>(async () =>
            makeNdjsonResponse([
                JSON.stringify({ id: 'bge-m3', status: 'installing', phase: 'queued' }),
                JSON.stringify({ id: 'bge-m3', status: 'failed', error: 'disk full' })
            ])
        );
        const server = new CapsuleServer({ fetchImpl, port: 19999 });
        await expect(server.install('bge-m3')).rejects.toThrow('disk full');
    });

    test('uninstall 在错误响应时透出服务端错误消息', async () => {
        const fetchImpl = jest.fn<CapsuleFetch>(async () =>
            makeJsonResponse({ error: { code: 'busy', message: '模型正在推理' } }, { status: 409 })
        );
        const server = new CapsuleServer({ fetchImpl, port: 19999 });
        await expect(server.uninstall('bge-m3')).rejects.toThrow('模型正在推理');
    });

    test('uninstall 成功返回结果', async () => {
        const fetchImpl = jest.fn<CapsuleFetch>(async () =>
            makeJsonResponse({ id: 'bge-m3', status: 'uninstalled', version: '0.1.0' })
        );
        const server = new CapsuleServer({ fetchImpl, port: 19999 });
        await expect(server.uninstall('bge-m3')).resolves.toMatchObject({ status: 'uninstalled' });
    });
});

describe('modelcapsule 服务启动与停止', () => {
    let tempDir: string;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-modelcapsule-serve-'));
    });

    afterEach(() => {
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('拉起 capsule serve 并等待健康检查通过，退出时优雅终止', async () => {
        const binaryPath = path.join(tempDir, 'capsule');
        fs.writeFileSync(binaryPath, 'fake');
        let healthCalls = 0;
        const fetchImpl = jest.fn<CapsuleFetch>(async (input) => {
            const url = String(input);
            if (url.endsWith('/health')) {
                healthCalls += 1;
                if (healthCalls < 3) throw new Error('not ready');
                return makeJsonResponse({ status: 'ok' });
            }
            return makeJsonResponse({});
        });
        const states: string[] = [];
        let child: ChildProcess | undefined;
        const spawnImpl = jest.fn((command: string, args: readonly string[]) => {
            const fake = new EventEmitter() as unknown as ChildProcess & {
                stdout: EventEmitter;
                stderr: EventEmitter;
                kill: jest.Mock;
            };
            fake.stdout = new EventEmitter();
            fake.stderr = new EventEmitter();
            fake.exitCode = null;
            fake.signalCode = null;
            fake.kill = jest.fn((signal?: string) => {
                fake.exitCode = 0;
                fake.emit('exit', 0, signal ?? null);
                return true;
            });
            child = fake;
            return fake;
        });
        const server = new CapsuleServer({
            binaryPath,
            port: CAPSULE_SERVE_PORT,
            fetchImpl,
            spawnImpl: spawnImpl as never,
            onStateChange: (state) => states.push(state.status),
            readyTimeoutMs: 1000,
            healthPollIntervalMs: 5
        });
        await server.ensureReady();
        expect(spawnImpl).toHaveBeenCalledWith(
            binaryPath,
            ['serve', '--port', String(CAPSULE_SERVE_PORT), '--api-key', CAPSULE_API_KEY],
            {
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true,
                env: process.env
            }
        );
        expect(states).toContain('starting');
        expect(states[states.length - 1]).toBe('ready');
        expect(server.getState().status).toBe('ready');

        await server.stop();
        expect((child as unknown as { kill: jest.Mock }).kill).toHaveBeenCalledWith('SIGTERM');
        expect(server.getState().status).toBe('idle');
    });

    test('已有 capsule serve 在端口运行则直接复用', async () => {
        const binaryPath = path.join(tempDir, 'capsule');
        const fetchImpl = jest.fn<CapsuleFetch>(async (input) => {
            if (String(input).endsWith('/health')) return makeJsonResponse({ status: 'ok' });
            return makeJsonResponse({});
        });
        const spawnImpl = jest.fn();
        const server = new CapsuleServer({
            binaryPath,
            fetchImpl,
            spawnImpl: spawnImpl as never
        });
        await server.ensureReady();
        expect(spawnImpl).not.toHaveBeenCalled();
        expect(server.getState().status).toBe('ready');
    });

    test('子进程提前退出时启动失败并清理进程', async () => {
        const binaryPath = path.join(tempDir, 'capsule');
        fs.writeFileSync(binaryPath, 'fake');
        let child: (ChildProcess & { kill: jest.Mock }) | undefined;
        const spawnImpl = jest.fn(() => {
            const fake = new EventEmitter() as unknown as ChildProcess & {
                stdout: EventEmitter;
                stderr: EventEmitter;
                kill: jest.Mock;
            };
            fake.stdout = new EventEmitter();
            fake.stderr = new EventEmitter();
            fake.exitCode = null;
            fake.signalCode = null;
            fake.kill = jest.fn(() => {
                fake.exitCode = 1;
                fake.emit('exit', 1, null);
                return true;
            });
            child = fake as never;
            setTimeout(() => {
                fake.exitCode = 1;
                fake.emit('exit', 1, null);
            }, 5);
            return fake;
        });
        const server = new CapsuleServer({
            binaryPath,
            fetchImpl: async () => {
                throw new Error('offline');
            },
            spawnImpl: spawnImpl as never,
            readyTimeoutMs: 500,
            healthPollIntervalMs: 5
        });
        await expect(server.ensureReady()).rejects.toThrow();
        expect(server.getState().status).toBe('error');
        expect(child).toBeDefined();
    });
});

describe('modelcapsule 模型供应商与默认模型', () => {
    test('已安装模型映射为对话/嵌入模型并生成合法别名', () => {
        const models = installedModelsToPluginAuthModels([
            { id: 'qwen3.5-0.8b', type: 'chat', modalities: { input: ['text', 'image'], output: ['text'] } },
            { id: 'bge-m3', type: 'embedding' },
            { id: 'qwen3-reranker-0.6b', type: 'rerank' },
            { id: '1bad id', type: 'chat' }
        ]);
        expect(models).toEqual([
            { alias: 'qwen3.5-0.8b', modelName: 'qwen3.5-0.8b', modelType: 'chat', vision: true },
            { alias: 'bge-m3', modelName: 'bge-m3', modelType: 'embedding' },
            { alias: 'm-1bad-id', modelName: '1bad id', modelType: 'chat' }
        ]);
        expect(modelCapsuleSettingAlias('qwen3.5-0.8b')).toBe('modelcapsule/qwen3.5-0.8b');
        expect(capsuleDefaultModelField('chat')).toBe('default_model');
        expect(capsuleDefaultModelField('embedding')).toBe('default_embedding_model');
    });
});

describe('modelcapsule 应用', () => {
    let tempDir: string;
    let originalPlatform: string;
    let app: ModelCapsuleApplication | undefined;

    const setPlatformValue = (platform: string) => {
        Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    };

    const setFakeCapsule = (installedState: {
        installed: Array<Record<string, unknown>>;
        catalog?: Array<Record<string, unknown>>;
    }) => {
        const fake = {
            ensureReady: jest.fn(async () => undefined),
            stop: jest.fn(async () => undefined),
            listInstalled: jest.fn(async () => installedState.installed),
            search: jest.fn(async () => installedState.catalog ?? []),
            install: jest.fn(async (id: string) => {
                const catalogItem = (installedState.catalog ?? []).find((item) => item.id === id);
                installedState.installed.push({
                    id,
                    type: catalogItem?.type ?? 'chat',
                    state: 'idle'
                });
                return { id, status: 'installed' };
            }),
            uninstall: jest.fn(async (id: string) => {
                installedState.installed = installedState.installed.filter((item) => item.id !== id);
                return { id, status: 'uninstalled' };
            })
        };
        (app as unknown as { capsule: typeof fake }).capsule = fake;
        return fake;
    };

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-modelcapsule-app-'));
        originalPlatform = process.platform;
        setPlatformValue('openharmony');
        setCustomOpendeskDirectory(tempDir);
        Setting.clearCache();
        unregisterModelCapsuleProvider();
        Setting.getInstance().setData({});
    });

    afterEach(async () => {
        try {
            await app?.beforeExit();
        } catch {
            /* best-effort */
        }
        app = undefined;
        unregisterModelCapsuleProvider();
        setPlatformValue(originalPlatform);
        setCustomOpendeskDirectory(undefined);
        Setting.clearCache();
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('仅 OpenHarmony 平台可用，其他平台不注册模型供应商', () => {
        setPlatformValue('linux');
        const linuxApp = new ModelCapsuleApplication();
        expect(linuxApp.isAvailable()).toBe(false);
        expect(modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID)).toBeUndefined();

        setPlatformValue('openharmony');
        app = new ModelCapsuleApplication();
        expect(app.isAvailable()).toBe(true);
        expect(modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID)).toBeDefined();
    });

    test('应用元信息与参数校验', async () => {
        app = new ModelCapsuleApplication();
        expect(app.bundleName).toBe('modelcapsule');
        expect(app.getName()).toBeTruthy();
        expect(app.getApiInfo()).toEqual({
            baseUrl: `http://127.0.0.1:${CAPSULE_SERVE_PORT}/v1`,
            apiKey: CAPSULE_API_KEY
        });
        const events = await app.getSupportedEvents();
        expect(events.map((event) => event.eventName)).toEqual([
            'serviceStateChanged',
            'modelsChanged',
            'installProgress'
        ]);
        await expect(app.installModel('')).rejects.toThrow();
        await expect(app.uninstallModel(123)).rejects.toThrow();
    });

    test('listModels 同步模型供应商并把已安装模型写入模型设置', async () => {
        app = new ModelCapsuleApplication();
        setFakeCapsule({
            installed: [
                { id: 'qwen3.5-0.8b', type: 'chat', state: 'idle' },
                { id: 'bge-m3', type: 'embedding', state: 'running' }
            ],
            catalog: [
                { id: 'qwen3.5-0.8b', name: 'Qwen3.5-0.8B', type: 'chat', version: '0.3.4' },
                { id: 'bge-m3', name: 'BGE-M3', type: 'embedding', version: '0.1.0' },
                { id: 'qwen3-reranker-0.6b', name: 'Reranker', type: 'rerank', version: '0.1.0' }
            ]
        });
        const result = await app.listModels();
        const chat = result.models.find((model) => model.id === 'qwen3.5-0.8b');
        const embedding = result.models.find((model) => model.id === 'bge-m3');
        const rerank = result.models.find((model) => model.id === 'qwen3-reranker-0.6b');
        expect(chat).toMatchObject({
            installed: true,
            modelType: 'chat',
            modelAlias: 'modelcapsule/qwen3.5-0.8b',
            isDefault: false
        });
        expect(embedding).toMatchObject({
            installed: true,
            modelType: 'embedding',
            modelAlias: 'modelcapsule/bge-m3'
        });
        expect(rerank?.modelType).toBeUndefined();

        const data = Setting.getInstance().getData();
        expect(data.providers.find((provider) => provider.name === MODELCAPSULE_PROVIDER_ID)).toMatchObject({
            provider_type: 'openai',
            base_url: `http://127.0.0.1:${CAPSULE_SERVE_PORT}/v1`,
            api_key: CAPSULE_API_KEY,
            auth_provider: MODELCAPSULE_PROVIDER_ID
        });
        expect(
            data.models
                .filter((model) => model.provider_name === MODELCAPSULE_PROVIDER_ID)
                .map((model) => `${model.alias}:${model.model_type}`)
        ).toEqual(['modelcapsule/qwen3.5-0.8b:chat', 'modelcapsule/bge-m3:embedding']);
    });

    test('setDefaultModel 按模型类型写入默认对话/嵌入模型', async () => {
        app = new ModelCapsuleApplication();
        setFakeCapsule({
            installed: [
                { id: 'qwen3.5-0.8b', type: 'chat', state: 'idle' },
                { id: 'bge-m3', type: 'embedding', state: 'idle' },
                { id: 'qwen3-reranker-0.6b', type: 'rerank', state: 'idle' }
            ],
            catalog: []
        });

        const chatResult = await app.setDefaultModel('qwen3.5-0.8b');
        expect(Setting.getInstance().getData().default_model).toBe('modelcapsule/qwen3.5-0.8b');
        expect(chatResult.models.find((model) => model.id === 'qwen3.5-0.8b')?.isDefault).toBe(true);

        const callWorkerSpy = jest
            .spyOn(ApplicationRegistry, 'callWorker')
            .mockResolvedValue({ status: 'ok', data: {} } as never);
        try {
            await app.setDefaultModel('bge-m3');
            expect(Setting.getInstance().getData().default_embedding_model).toBe('modelcapsule/bge-m3');
            // 默认嵌入模型变化必须通知 filemgr 重新应用嵌入配置（切换基础索引/完整索引）
            expect(callWorkerSpy).toHaveBeenCalledWith('filemgr', 'embeddingConfigChanged');
        } finally {
            callWorkerSpy.mockRestore();
        }

        await expect(app.setDefaultModel('qwen3-reranker-0.6b')).rejects.toThrow();
        await expect(app.setDefaultModel('missing-model')).rejects.toThrow();
    });

    test('重新启动注册供应商时保留上次的模型设置与默认模型选择', async () => {
        app = new ModelCapsuleApplication();
        setFakeCapsule({
            installed: [{ id: 'qwen3.5-0.8b', type: 'chat', state: 'idle' }],
            catalog: []
        });
        await app.setDefaultModel('qwen3.5-0.8b');
        expect(Setting.getInstance().getData().default_model).toBe('modelcapsule/qwen3.5-0.8b');

        await app.beforeExit();
        app = new ModelCapsuleApplication();
        const data = Setting.getInstance().getData();
        expect(data.default_model).toBe('modelcapsule/qwen3.5-0.8b');
        expect(
            data.models.some(
                (model) =>
                    model.provider_name === MODELCAPSULE_PROVIDER_ID && model.alias === 'modelcapsule/qwen3.5-0.8b'
            )
        ).toBe(true);
    });

    test('安装与卸载后同步模型供应商列表', async () => {
        app = new ModelCapsuleApplication();
        const state = {
            installed: [] as Array<Record<string, unknown>>,
            catalog: [{ id: 'qwen3.5-0.8b', type: 'chat' }]
        };
        setFakeCapsule(state);

        await app.installModel('qwen3.5-0.8b');
        let aliases = Setting.getInstance()
            .getData()
            .models.filter((model) => model.provider_name === MODELCAPSULE_PROVIDER_ID)
            .map((model) => model.alias);
        expect(aliases).toEqual(['modelcapsule/qwen3.5-0.8b']);

        await app.uninstallModel('qwen3.5-0.8b');
        aliases = Setting.getInstance()
            .getData()
            .models.filter((model) => model.provider_name === MODELCAPSULE_PROVIDER_ID)
            .map((model) => model.alias);
        expect(aliases).toEqual([]);
    });
});

describe('modelcapsule 本地 HTTP 客户端', () => {
    async function startServer(handler: http.RequestListener): Promise<{ port: number; close: () => Promise<void> }> {
        const server = http.createServer(handler);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address() as AddressInfo;
        return {
            port,
            close: () => new Promise<void>((resolve) => server.close(() => resolve()))
        };
    }

    test('POST /manage 请求不携带浏览器 Origin/Sec-Fetch-Site 头，可通过写操作校验', async () => {
        const seenHeaders: http.IncomingHttpHeaders[] = [];
        const local = await startServer((req, res) => {
            seenHeaders.push(req.headers);
            if (req.headers.origin || req.headers['sec-fetch-site']) {
                res.writeHead(403, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ error: { code: 'forbidden', message: '浏览器写操作需要 API Key' } }));
                return;
            }
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ id: 'bge-m3', status: 'uninstalled', version: '0.1.0' }));
        });
        try {
            const server = new CapsuleServer({ port: local.port });
            await expect(server.uninstall('bge-m3')).resolves.toMatchObject({ status: 'uninstalled' });
            expect(seenHeaders).toHaveLength(1);
            expect(seenHeaders[0].origin).toBeUndefined();
            expect(seenHeaders[0]['sec-fetch-site']).toBeUndefined();
            expect(seenHeaders[0].authorization).toBe(`Bearer ${CAPSULE_API_KEY}`);
        } finally {
            await local.close();
        }
    });

    test('默认客户端支持 NDJSON 流式安装进度', async () => {
        const local = await startServer((_req, res) => {
            res.writeHead(200, { 'content-type': 'application/x-ndjson' });
            res.write(`${JSON.stringify({ id: 'bge-m3', status: 'installing', phase: 'queued' })}\n`);
            setTimeout(() => {
                res.write(`${JSON.stringify({ id: 'bge-m3', status: 'installed', version: '0.1.0' })}\n`);
                res.end();
            }, 10);
        });
        try {
            const server = new CapsuleServer({ port: local.port });
            const events: Array<Record<string, unknown>> = [];
            const result = await server.install('bge-m3', (event) => events.push(event));
            expect(events.map((event) => event.status)).toEqual(['installing', 'installed']);
            expect(result).toMatchObject({ status: 'installed', version: '0.1.0' });
        } finally {
            await local.close();
        }
    });
});
