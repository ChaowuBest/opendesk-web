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
import { t } from '../../../main/applications/modelcapsule/locale/index.js';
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

    test('已安装模型对比仓库版本标记可升级', () => {
        const cards = mergeModelCapsules(
            [
                { id: 'qwen3.5-0.8b', version: '0.3.6', type: 'chat' },
                { id: 'bge-m3', version: '0.2.0', type: 'embedding' },
                { id: 'new-model', version: '1.0.0', type: 'chat' }
            ],
            [
                { id: 'qwen3.5-0.8b', version: '0.3.5', state: 'idle' },
                { id: 'bge-m3', version: '0.2.0', state: 'idle' },
                { id: 'legacy-model', version: '0.9.0', state: 'idle' }
            ]
        );
        expect(cards[0]).toMatchObject({
            version: '0.3.6',
            installedVersion: '0.3.5',
            installed: true,
            hasUpgrade: true
        });
        expect(cards[1]).toMatchObject({ installedVersion: '0.2.0', hasUpgrade: false });
        expect(cards[2]).toMatchObject({ installed: false, hasUpgrade: false });
        expect(cards[2].installedVersion).toBeUndefined();
        // 仅本机可见的已安装条目回退展示本地版本，且不提示升级
        expect(cards[3]).toMatchObject({
            id: 'legacy-model',
            version: '0.9.0',
            installedVersion: '0.9.0',
            hasUpgrade: false
        });
    });

    test('服务端未上报本地版本时不提示升级', () => {
        const cards = mergeModelCapsules(
            [{ id: 'qwen3.5-0.8b', version: '0.3.6', type: 'chat' }],
            [{ id: 'qwen3.5-0.8b', state: 'idle' }]
        );
        expect(cards[0]).toMatchObject({ installed: true, hasUpgrade: false });
        expect(cards[0].installedVersion).toBeUndefined();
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
        expect(path.relative(tempDir, getCapsuleBinaryPath(tempDir))).toBe(path.join('.modelcapsule', 'capsule'));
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

    test('upgrade 流式解析 NDJSON 进度并返回升级终态', async () => {
        const events: Array<Record<string, unknown>> = [];
        const fetchImpl = jest.fn<CapsuleFetch>(async () =>
            makeNdjsonResponse([
                JSON.stringify({ id: 'qwen3.5-0.8b', status: 'upgrading', phase: 'queued' }),
                JSON.stringify({ id: 'qwen3.5-0.8b', status: 'upgrading', phase: 'tgz', bytes: 5, total: 10 }),
                JSON.stringify({
                    id: 'qwen3.5-0.8b',
                    status: 'installed',
                    version: '0.3.6',
                    previous_version: '0.3.5'
                })
            ])
        );
        const server = new CapsuleServer({ fetchImpl, port: 19999 });
        const result = await server.upgrade('qwen3.5-0.8b', (event) => events.push(event));
        expect(fetchImpl).toHaveBeenCalledWith(
            'http://127.0.0.1:19999/manage/upgrade?capsule-id=qwen3.5-0.8b&stream=1',
            { method: 'POST', headers: { Authorization: `Bearer ${CAPSULE_API_KEY}` } }
        );
        expect(events).toHaveLength(3);
        expect(events[1]).toMatchObject({ status: 'upgrading', phase: 'tgz', bytes: 5, total: 10 });
        expect(result).toMatchObject({ status: 'installed', version: '0.3.6', previous_version: '0.3.5' });
    });

    test('upgrade 已是最新版本时直接返回已安装结果', async () => {
        const fetchImpl = jest.fn<CapsuleFetch>(async () =>
            makeJsonResponse({
                id: 'qwen3.5-0.8b',
                status: 'installed',
                version: '0.3.6',
                already_installed: true
            })
        );
        const server = new CapsuleServer({ fetchImpl, port: 19999 });
        await expect(server.upgrade('qwen3.5-0.8b')).resolves.toMatchObject({
            status: 'installed',
            already_installed: true
        });
    });

    test('upgrade 终态 failed 时抛出服务端错误', async () => {
        const fetchImpl = jest.fn<CapsuleFetch>(async () =>
            makeNdjsonResponse([
                JSON.stringify({ id: 'qwen3.5-0.8b', status: 'upgrading', phase: 'queued' }),
                JSON.stringify({ id: 'qwen3.5-0.8b', status: 'failed', error: '校验失败' })
            ])
        );
        const server = new CapsuleServer({ fetchImpl, port: 19999 });
        await expect(server.upgrade('qwen3.5-0.8b')).rejects.toThrow('校验失败');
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

    test('启动过程中 stop 取消启动并让调用方感知未就绪，状态回到 idle', async () => {
        const binaryPath = path.join(tempDir, 'capsule');
        fs.writeFileSync(binaryPath, 'fake');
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
            fake.kill = jest.fn((signal?: string) => {
                fake.exitCode = 0;
                fake.emit('exit', 0, signal ?? null);
                return true;
            });
            return fake;
        });
        const server = new CapsuleServer({
            binaryPath,
            fetchImpl: async () => {
                throw new Error('offline');
            },
            spawnImpl: spawnImpl as never,
            readyTimeoutMs: 1000,
            healthPollIntervalMs: 5
        });
        const pending = server.ensureReady();
        await new Promise((resolve) => setTimeout(resolve, 10));
        const stopping = server.stop();
        await expect(pending).rejects.toThrow();
        await stopping;
        expect(server.getState().status).toBe('idle');
    });

    test('停止过程中再次 ensureReady 等停止完成后再重新拉起服务', async () => {
        const binaryPath = path.join(tempDir, 'capsule');
        fs.writeFileSync(binaryPath, 'fake');
        let healthReady = false;
        const fetchImpl = jest.fn<CapsuleFetch>(async (input) => {
            if (String(input).endsWith('/health')) {
                if (!healthReady) throw new Error('not ready');
                return makeJsonResponse({ status: 'ok' });
            }
            return makeJsonResponse({});
        });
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
            let killed = false;
            fake.kill = jest.fn((signal?: string) => {
                if (killed) return true;
                killed = true;
                healthReady = false;
                setTimeout(() => {
                    fake.exitCode = 0;
                    fake.emit('exit', 0, signal ?? null);
                }, 30);
                return true;
            });
            healthReady = true;
            return fake;
        });
        const server = new CapsuleServer({
            binaryPath,
            fetchImpl,
            spawnImpl: spawnImpl as never,
            readyTimeoutMs: 1000,
            healthPollIntervalMs: 5
        });
        await server.ensureReady();
        expect(server.getState().status).toBe('ready');

        const stopping = server.stop();
        const restarting = server.ensureReady();
        await stopping;
        await restarting;
        expect(server.getState().status).toBe('ready');
        expect(spawnImpl).toHaveBeenCalledTimes(2);
        await server.stop();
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
            getState: jest.fn(() => ({ status: 'idle', port: 0, binaryPath: '' })),
            ensureReady: jest.fn(async () => {
                fake.getState.mockReturnValue({ status: 'ready', port: 0, binaryPath: '' });
            }),
            stop: jest.fn(async () => undefined),
            listInstalled: jest.fn(async () => installedState.installed),
            getServiceStats: jest.fn(async () => ({})),
            resetServiceStats: jest.fn(async () => undefined),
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
            upgrade: jest.fn(async (id: string) => {
                const catalogItem = (installedState.catalog ?? []).find((item) => item.id === id);
                const existing = installedState.installed.find((item) => item.id === id);
                const previousVersion = typeof existing?.version === 'string' ? existing.version : undefined;
                const latestVersion = typeof catalogItem?.version === 'string' ? catalogItem.version : undefined;
                if (existing && latestVersion) existing.version = latestVersion;
                return {
                    id,
                    status: 'installed',
                    version: latestVersion ?? previousVersion,
                    previous_version: previousVersion
                };
            }),
            uninstall: jest.fn(async (id: string) => {
                installedState.installed = installedState.installed.filter((item) => item.id !== id);
                return { id, status: 'uninstalled' };
            })
        };
        (app as unknown as { capsule: typeof fake }).capsule = fake;
        return fake;
    };

    /** 修改实验性应用开关（debug.experimental_features.applications.modelcapsule） */
    const setExperimentalEnabled = (enabled: boolean) => {
        const data = Setting.getInstance().getData();
        Setting.getInstance().setData({
            ...data,
            debug: {
                ...data.debug,
                experimental_features: {
                    ...data.debug?.experimental_features,
                    applications: {
                        ...data.debug?.experimental_features?.applications,
                        modelcapsule: enabled
                    }
                }
            }
        });
    };

    /**
     * 轮询等待异步启停链到达可观测状态（如供应商已注销）。
     * 不按微任务/宏任务步数等待：启停链内部再加 await 也不影响用例稳定性。
     */
    const waitFor = async (predicate: () => boolean): Promise<void> => {
        const deadline = Date.now() + 2000;
        while (!predicate()) {
            if (Date.now() > deadline) {
                throw new Error('waitFor: 条件在超时前未成立');
            }
            await new Promise((resolve) => setImmediate(resolve));
        }
    };

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-modelcapsule-app-'));
        originalPlatform = process.platform;
        setPlatformValue('openharmony');
        setCustomOpendeskDirectory(tempDir);
        Setting.clearCache();
        unregisterModelCapsuleProvider();
        // 本地模型管理默认作为实验性应用关闭；除专门的门禁用例外，其余用例在开启状态下验证功能
        Setting.getInstance().setData({
            debug: { experimental_features: { applications: { modelcapsule: true } } }
        });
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
        // 本地模型管理是实验性应用：系统设置中手动开启，默认关闭
        expect(app.isExperimental()).toBe(true);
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

    test('实验性功能默认关闭：不注册供应商、不预热服务，并清理历史残留设置', async () => {
        // 开启状态下先留下本地模型与默认模型选择，模拟升级前已经在用本地模型的用户
        app = new ModelCapsuleApplication();
        setFakeCapsule({
            installed: [{ id: 'qwen3.5-0.8b', type: 'chat', state: 'idle' }],
            catalog: []
        });
        await app.setDefaultModel('qwen3.5-0.8b');
        expect(Setting.getInstance().getData().default_model).toBe('modelcapsule/qwen3.5-0.8b');
        await app.beforeExit();
        app = undefined;
        unregisterModelCapsuleProvider();

        // 默认（实验性开关未开启）重启：应用元信息仍标记为实验性，但后台副作用全部停止
        setExperimentalEnabled(false);
        app = new ModelCapsuleApplication();
        expect(app.isExperimental()).toBe(true);
        expect(modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID)).toBeUndefined();
        const data = Setting.getInstance().getData();
        expect(data.providers.some((provider) => provider.name === MODELCAPSULE_PROVIDER_ID)).toBe(false);
        expect(data.models.some((model) => model.provider_name === MODELCAPSULE_PROVIDER_ID)).toBe(false);
        expect(data.default_model).toBe('');

        const fake = setFakeCapsule({ installed: [], catalog: [] });
        await app.ensureLoaded();
        expect(fake.ensureReady).not.toHaveBeenCalled();
        // 必须命中实验性门禁本身的报错，不能依赖"服务未启动/总开关关闭"等其他报错
        const experimentalError = t('error.experimentalDisabled');
        await expect(app.listModels()).rejects.toThrow(experimentalError);
        await expect(app.installModel('qwen3.5-0.8b')).rejects.toThrow(experimentalError);
        await expect(app.startService()).rejects.toThrow(experimentalError);
    });

    test('运行时切换实验性开关立即生效：开启恢复注册与预热，关闭停服清设置', async () => {
        const originalApplications = ApplicationRegistry.applications;
        try {
            setExperimentalEnabled(false);
            app = new ModelCapsuleApplication();
            // 运行时切换只作用于注册中的实例
            const registry = new Map(originalApplications);
            registry.set('modelcapsule', app);
            ApplicationRegistry.applications = registry;
            const fake = setFakeCapsule({ installed: [], catalog: [] });
            expect(modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID)).toBeUndefined();

            // 系统设置中手动开启：注册模型供应商并预热 capsule serve
            setExperimentalEnabled(true);
            expect(modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID)).toBeDefined();
            expect(fake.ensureReady).toHaveBeenCalledTimes(1);

            // 与实验性开关无关的设置变更不重复启停
            const current = Setting.getInstance().getData();
            Setting.getInstance().setData({ ...current, default_workspace: '/tmp/unrelated-workspace' });
            expect(fake.ensureReady).toHaveBeenCalledTimes(1);
            expect(fake.stop).not.toHaveBeenCalled();

            // 关闭实验性功能：停服、注销供应商并清掉设置里的本地模型
            setExperimentalEnabled(false);
            await waitFor(() => modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID) === undefined);
            expect(fake.stop).toHaveBeenCalledTimes(1);
            expect(modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID)).toBeUndefined();
            const data = Setting.getInstance().getData();
            expect(data.providers.some((provider) => provider.name === MODELCAPSULE_PROVIDER_ID)).toBe(false);
        } finally {
            ApplicationRegistry.applications = originalApplications;
        }
    });

    test('总开关打开但实验性功能关闭时不启动服务，重新开启实验性功能后才拉起', async () => {
        setExperimentalEnabled(false);
        app = new ModelCapsuleApplication();
        const fake = setFakeCapsule({ installed: [], catalog: [] });
        const result = await app.setServiceEnabled(true);
        expect(result.enabled).toBe(true);
        expect(fake.ensureReady).not.toHaveBeenCalled();
        // 总开关状态照常持久化，实验性功能重新开启时按启动流程拉起
        expect(app.getServiceEnabled()).toBe(true);

        const originalApplications = ApplicationRegistry.applications;
        try {
            const registry = new Map(originalApplications);
            registry.set('modelcapsule', app);
            ApplicationRegistry.applications = registry;
            setExperimentalEnabled(true);
            expect(fake.ensureReady).toHaveBeenCalledTimes(1);
        } finally {
            ApplicationRegistry.applications = originalApplications;
        }
    });

    test('关闭流程进行中重新打开实验性功能时，迟到的清理不拆除恢复后的注册', async () => {
        const originalApplications = ApplicationRegistry.applications;
        try {
            setExperimentalEnabled(false);
            app = new ModelCapsuleApplication();
            const registry = new Map(originalApplications);
            registry.set('modelcapsule', app);
            ApplicationRegistry.applications = registry;
            const fake = setFakeCapsule({ installed: [], catalog: [] });

            setExperimentalEnabled(true);
            expect(modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID)).toBeDefined();

            // 抓住订阅回调触发的启停链 Promise：本用例期望结果是"清理被跳过"，
            // 没有可轮询的终止条件，改为 await 整条链收尾，不按微任务步数等待
            const switchChanges: Array<Promise<void>> = [];
            const realSwitchChange = app.applyExperimentalSwitchChange.bind(app);
            jest.spyOn(app, 'applyExperimentalSwitchChange').mockImplementation(() => {
                const pending = realSwitchChange();
                switchChanges.push(pending);
                return pending;
            });

            // 把 capsule.stop 挂起，模拟关闭清理进行期间用户又打开了实验性功能
            let releaseStop = () => {};
            fake.stop.mockImplementation(async () => {
                await new Promise<void>((resolve) => {
                    releaseStop = resolve;
                });
            });
            setExperimentalEnabled(false);
            setExperimentalEnabled(true);
            releaseStop();
            await Promise.all(switchChanges);
            // 清理被跳过：恢复后的注册保留，服务保持运行
            expect(modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID)).toBeDefined();
            expect(fake.stop).toHaveBeenCalledTimes(1);
            fake.stop.mockImplementation(async () => undefined);
        } finally {
            ApplicationRegistry.applications = originalApplications;
        }
    });

    test('getServiceStats 在实验性功能关闭时按未启用兜底，即使总开关开启且服务处于 ready', async () => {
        app = new ModelCapsuleApplication();
        const fake = setFakeCapsule({ installed: [], catalog: [] });
        await app.startService();
        fake.getState.mockReturnValue({ status: 'ready', port: 0, binaryPath: '' });
        fake.getServiceStats.mockResolvedValue({ usage: { requests_total: 7 } });
        const running = await app.getServiceStats();
        expect(running.serviceEnabled).toBe(true);
        expect(running.requestsTotal).toBe(7);

        // 实验性功能关闭：持久化的总开关仍为 true、capsule 状态也仍是 ready，统计同样按未启用兜底
        setExperimentalEnabled(false);
        fake.getServiceStats.mockClear();
        const stats = await app.getServiceStats();
        expect(app.getServiceEnabled()).toBe(true);
        expect(stats.serviceEnabled).toBe(false);
        expect(stats.status).toBe('idle');
        expect(stats.requestsTotal).toBe(0);
        expect(fake.getServiceStats).not.toHaveBeenCalled();
    });

    test('关闭时 capsule serve 停止失败：清理照常执行而非静默跳过', async () => {
        const originalApplications = ApplicationRegistry.applications;
        try {
            app = new ModelCapsuleApplication();
            const registry = new Map(originalApplications);
            registry.set('modelcapsule', app);
            ApplicationRegistry.applications = registry;
            const fake = setFakeCapsule({
                installed: [{ id: 'qwen3.5-0.8b', type: 'chat', state: 'idle' }],
                catalog: []
            });
            await app.setDefaultModel('qwen3.5-0.8b');
            expect(Setting.getInstance().getData().default_model).toBe('modelcapsule/qwen3.5-0.8b');

            // 停止服务抛错（如进程终止异常）：注销供应商与设置清理不受影响，
            // 否则关闭开关后模型选择器会残留不可用的本地模型
            fake.stop.mockRejectedValue(new Error('terminate failed'));
            setExperimentalEnabled(false);
            await waitFor(() => modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID) === undefined);
            expect(fake.stop).toHaveBeenCalledTimes(1);
            const data = Setting.getInstance().getData();
            expect(data.providers.some((provider) => provider.name === MODELCAPSULE_PROVIDER_ID)).toBe(false);
            expect(data.default_model).toBe('');
        } finally {
            ApplicationRegistry.applications = originalApplications;
        }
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
            // 默认嵌入模型变化必须通知 filemgr 重新应用嵌入配置（切换基础索引/完整索引）；
            // 副作用转入后台执行，等它跑到 filemgr 同步步骤。
            await new Promise((resolve) => setImmediate(resolve));
            expect(callWorkerSpy).toHaveBeenCalledWith('filemgr', 'embeddingConfigChanged');
        } finally {
            callWorkerSpy.mockRestore();
        }

        await expect(app.setDefaultModel('qwen3-reranker-0.6b')).rejects.toThrow();
        await expect(app.setDefaultModel('missing-model')).rejects.toThrow();
    });

    test('模型生效副作用阻塞时 setDefaultModel 仍立即返回并刷新默认标记', async () => {
        app = new ModelCapsuleApplication();
        setFakeCapsule({
            installed: [{ id: 'bge-m3', type: 'embedding', state: 'idle' }],
            catalog: []
        });
        const neverResolving = new Promise(() => {});
        const callWorkerSpy = jest.spyOn(ApplicationRegistry, 'callWorker').mockReturnValue(neverResolving as never);
        try {
            const result = await app.setDefaultModel('bge-m3');
            expect(Setting.getInstance().getData().default_embedding_model).toBe('modelcapsule/bge-m3');
            expect(result.models.find((model) => model.id === 'bge-m3')?.isDefault).toBe(true);
            // 后台仍会发起 filemgr 嵌入配置同步，但不能阻塞界面返回
            await new Promise((resolve) => setImmediate(resolve));
            expect(callWorkerSpy).toHaveBeenCalledWith('filemgr', 'embeddingConfigChanged');
        } finally {
            callWorkerSpy.mockRestore();
        }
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

    test('总开关状态持久化在应用数据目录，关闭时停止服务并阻止后续启动', async () => {
        app = new ModelCapsuleApplication();
        const fake = setFakeCapsule({
            installed: [{ id: 'qwen3.5-0.8b', type: 'chat', state: 'idle' }],
            catalog: []
        });
        const settingsFile = path.join(tempDir, 'apps', 'modelcapsule', 'service-settings.json');
        expect(app.getServiceEnabled()).toBe(true);

        await expect(app.setServiceEnabled('off' as never)).rejects.toThrow();

        const off = await app.setServiceEnabled(false);
        expect(off.enabled).toBe(false);
        expect(fake.stop).toHaveBeenCalledTimes(1);
        expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8'))).toEqual({ enabled: false });
        expect(app.getServiceEnabled()).toBe(false);
        expect(modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID)).toBeUndefined();
        await expect(app.listModels()).rejects.toThrow();
        await expect(app.startService()).rejects.toThrow();
        await expect(app.installModel('qwen3.5-0.8b')).rejects.toThrow();
        await app.ensureLoaded();
        expect(fake.ensureReady).not.toHaveBeenCalled();

        const on = await app.setServiceEnabled(true);
        expect(on.enabled).toBe(true);
        expect(on.state.status).toBe('ready');
        expect(fake.ensureReady).toHaveBeenCalledTimes(1);
        expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8'))).toEqual({ enabled: true });
        expect(modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID)).toBeDefined();

        await app.setServiceEnabled(false);
        await app.beforeExit();
        app = new ModelCapsuleApplication();
        expect(app.getServiceEnabled()).toBe(false);
        expect(modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID)).toBeUndefined();
        const restartedFake = setFakeCapsule({ installed: [], catalog: [] });
        await app.ensureLoaded();
        expect(restartedFake.ensureReady).not.toHaveBeenCalled();
    });

    test('关闭总开关清掉本地供应商设置与默认模型选择，供应商名称支持本地化', async () => {
        app = new ModelCapsuleApplication();
        setFakeCapsule({
            installed: [{ id: 'qwen3.5-0.8b', type: 'chat', state: 'idle' }],
            catalog: []
        });
        expect(modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID)?.provider.displayName).toEqual({
            en: 'LocalModel',
            zh: '本地模型'
        });

        await app.setDefaultModel('qwen3.5-0.8b');
        let data = Setting.getInstance().getData();
        expect(data.default_model).toBe('modelcapsule/qwen3.5-0.8b');
        expect(data.models.some((model) => model.provider_name === MODELCAPSULE_PROVIDER_ID)).toBe(true);
        expect(data.providers.some((provider) => provider.name === MODELCAPSULE_PROVIDER_ID)).toBe(true);

        await app.setServiceEnabled(false);
        data = Setting.getInstance().getData();
        expect(data.default_model).toBe('');
        expect(data.models.some((model) => model.provider_name === MODELCAPSULE_PROVIDER_ID)).toBe(false);
        expect(data.providers.some((provider) => provider.name === MODELCAPSULE_PROVIDER_ID)).toBe(false);

        // 重启后保持关闭状态，不会重新注册供应商或残留本地模型
        app = new ModelCapsuleApplication();
        expect(app.getServiceEnabled()).toBe(false);
        expect(modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID)).toBeUndefined();
        expect(
            Setting.getInstance()
                .getData()
                .models.some((model) => model.provider_name === MODELCAPSULE_PROVIDER_ID)
        ).toBe(false);
    });

    test('upgradeModel 调用服务端升级并刷新已安装版本', async () => {
        app = new ModelCapsuleApplication();
        const fake = setFakeCapsule({
            installed: [{ id: 'qwen3.5-0.8b', type: 'chat', state: 'idle', version: '0.3.5' }],
            catalog: [{ id: 'qwen3.5-0.8b', type: 'chat', version: '0.3.6' }]
        });
        const result = await app.upgradeModel('qwen3.5-0.8b');
        expect(fake.upgrade).toHaveBeenCalledWith('qwen3.5-0.8b', expect.any(Function));
        expect(result).toMatchObject({ status: 'installed', version: '0.3.6', previous_version: '0.3.5' });
        const models = (await app.listModels()).models;
        expect(models.find((model) => model.id === 'qwen3.5-0.8b')).toMatchObject({
            installed: true,
            installedVersion: '0.3.6',
            hasUpgrade: false
        });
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

    test('getServiceStats 汇总 /manage/capsule/stats 的用量与近 12 小时曲线', async () => {
        app = new ModelCapsuleApplication();
        const fake = setFakeCapsule({
            installed: [
                { id: 'bge-m3', type: 'embedding', state: 'running' },
                { id: 'qwen3.5-0.8b', type: 'chat', state: 'idle' }
            ],
            catalog: []
        });
        fake.getState.mockReturnValue({ status: 'ready', port: 0, binaryPath: '' });
        fake.getServiceStats.mockResolvedValue({
            uptime_s: 3600,
            models: [
                {
                    id: 'bge-m3',
                    type: 'embedding',
                    state: 'running',
                    rss_mb: 512,
                    uptime_s: 120,
                    usage: {
                        requests_total: 4,
                        failures_total: 0,
                        prompt_tokens: 2000,
                        completion_tokens: 0,
                        total_tokens: 2000,
                        prefill_ms: 1000,
                        decode_ms: 0,
                        timed_requests: 4,
                        timed_prompt_tokens: 2000,
                        timed_completion_tokens: 0,
                        hourly: [{ hour_start: 1767571200, requests: 2 }]
                    }
                },
                { id: 'qwen3.5-0.8b', type: 'chat', state: 'idle' }
            ],
            usage: {
                requests_total: 12,
                failures_total: 1,
                prompt_tokens: 100,
                completion_tokens: 20,
                total_tokens: 120,
                prefill_ms: 2500,
                decode_ms: 1250,
                timed_requests: 10,
                timed_prompt_tokens: 90,
                timed_completion_tokens: 18,
                hourly: [{ hour_start: 1767571200, requests: 3 }]
            }
        });

        const stats = await app.getServiceStats();
        expect(stats).toMatchObject({
            serviceEnabled: true,
            status: 'ready',
            uptimeSeconds: 3600,
            requestsTotal: 12,
            failuresTotal: 1,
            promptTokens: 100,
            completionTokens: 20,
            totalTokens: 120,
            prefillMs: 2500,
            decodeMs: 1250,
            timedRequests: 10,
            timedPromptTokens: 90,
            timedCompletionTokens: 18,
            runningModels: 1
        });
        expect(stats.hourly).toEqual([{ hourStart: 1767571200000, requests: 3 }]);
        const embed = stats.models.find((model) => model.id === 'bge-m3');
        expect(embed).toMatchObject({
            type: 'embedding',
            state: 'running',
            running: true,
            rssMb: 512,
            uptimeSeconds: 120,
            requestsTotal: 4,
            promptTokens: 2000,
            prefillMs: 1000,
            timedRequests: 4,
            timedPromptTokens: 2000
        });
        expect(embed?.hourly).toEqual([{ hourStart: 1767571200000, requests: 2 }]);
        expect(stats.models.find((model) => model.id === 'qwen3.5-0.8b')).toMatchObject({
            state: 'idle',
            running: false,
            requestsTotal: 0
        });

        // 服务未就绪时返回零值兜底，不访问 capsule 统计接口
        fake.getState.mockReturnValue({ status: 'idle', port: 0, binaryPath: '' });
        fake.getServiceStats.mockClear();
        const offline = await app.getServiceStats();
        expect(offline.status).toBe('idle');
        expect(offline.requestsTotal).toBe(0);
        expect(fake.getServiceStats).not.toHaveBeenCalled();

        await app.resetServiceStats();
        expect(fake.resetServiceStats).toHaveBeenCalledTimes(1);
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
