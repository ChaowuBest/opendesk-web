import { afterEach, describe, expect, jest, test } from '@jest/globals';
import FileManagerWorker from '../../../../main/applications/filemgr/worker.js';
import { notifyFileMgrEmbeddingConfigChanged } from '../../../../main/applications/filemgr/embedding-config.js';
import { embeddingConfigSignature } from '../../../../main/applications/filemgr/embedding-config-signature.js';
import { ApplicationRegistry } from '../../../../main/applications/registry.js';
import { logger } from '../../../../main/utils/logger.js';

function createWorkerHarness(initialMode: 'full' | 'base-only', nextMode: 'full' | 'base-only') {
    const worker: any = new FileManagerWorker('filemgr-embedding-test', '/nonexistent/filemgr-embedding-test');
    const storage: any = {
        mode: initialMode,
        storage: { connection: 'fake' },
        scannerState: { roots: {} },
        retrieval: {
            prepare: jest.fn(async () => {
                storage.mode = nextMode;
            })
        }
    };
    worker.status = 'running';
    worker.storage = storage;
    worker.config = { entries: [] };
    worker._lastConfig = worker._normalizeConfig(worker.config);
    worker._emitStatusChanged = jest.fn(async () => {});
    worker._getSourceControlSnapshot = jest.fn(async () => ({ entries: [] }));
    worker.scanners = new Map();
    return { worker, storage, prepare: storage.retrieval.prepare };
}

describe('filemgr 嵌入配置变更', () => {
    test('清空默认嵌入模型使模式从 full 降为 base-only 时推送 mode 状态快照', async () => {
        const { worker, storage, prepare } = createWorkerHarness('full', 'base-only');

        await expect(worker.embeddingConfigChanged()).resolves.toEqual(expect.objectContaining({ status: 'ok' }));

        expect(prepare).toHaveBeenCalledTimes(1);
        expect(storage.mode).toBe('base-only');
        expect(worker._emitStatusChanged).toHaveBeenCalledTimes(1);
        expect(worker._emitStatusChanged).toHaveBeenCalledWith('mode');
        expect(worker._pendingEmbeddingConfigChange).toBe(false);
    });

    test('已是 base-only 时再次同步嵌入配置仍推送 embedding-config 状态快照', async () => {
        const { worker, storage, prepare } = createWorkerHarness('base-only', 'base-only');

        await worker.embeddingConfigChanged();

        expect(prepare).toHaveBeenCalledTimes(1);
        expect(storage.mode).toBe('base-only');
        expect(worker._emitStatusChanged).toHaveBeenCalledTimes(1);
        expect(worker._emitStatusChanged).toHaveBeenCalledWith('embedding-config');
    });

    test('初始化进行中收到嵌入配置变更时只排队初始化续跑，不直接执行 prepare', async () => {
        const { worker, prepare } = createWorkerHarness('full', 'base-only');
        worker._initializing = true;
        const schedule = jest.fn();
        worker._scheduleInitializeContinuation = schedule;

        const result = await worker.embeddingConfigChanged();

        expect(result.status).toBe('ok');
        expect(prepare).not.toHaveBeenCalled();
        expect(schedule).toHaveBeenCalledWith(1, 'embedding config changed', { embeddingConfigToken: 1 });
        expect(worker._pendingEmbeddingConfigChange).toBe(true);
    });
});

describe('notifyFileMgrEmbeddingConfigChanged', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    const settings = (embeddingModel: string) => ({
        default_embedding_model: embeddingModel,
        providers: [{ name: 'fixture', base_url: 'http://127.0.0.1:1/v1', api_key: '' }],
        models: [{ alias: 'test-embed', provider_name: 'fixture', model_name: 'bge-m3', model_type: 'embedding' }]
    });

    test('callWorker 返回 error 时记录告警而不是静默吞掉', async () => {
        const callWorker = jest
            .spyOn(ApplicationRegistry, 'callWorker')
            .mockResolvedValue({ status: 'error', message: 'boom' } as any);
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});

        await notifyFileMgrEmbeddingConfigChanged(settings('test-embed'), settings(''));

        expect(callWorker).toHaveBeenCalledWith('filemgr', 'embeddingConfigChanged');
        expect(warn).toHaveBeenCalledWith('[filemgr] failed to sync embedding config change: boom');
    });

    test('嵌入配置指纹未变化时不通知 filemgr worker', async () => {
        const callWorker = jest.spyOn(ApplicationRegistry, 'callWorker').mockResolvedValue({ status: 'ok' });

        await notifyFileMgrEmbeddingConfigChanged(settings('test-embed'), settings('test-embed'));

        expect(callWorker).not.toHaveBeenCalled();
    });

    test('custom_headers 变化会改变嵌入配置指纹并通知 filemgr worker', async () => {
        const before = settings('test-embed');
        const after = {
            ...before,
            models: [{ ...before.models[0], custom_headers: { 'X-Client': 'desk' } }]
        };
        expect(embeddingConfigSignature(after)).not.toBe(embeddingConfigSignature(before));

        const callWorker = jest.spyOn(ApplicationRegistry, 'callWorker').mockResolvedValue({ status: 'ok' });
        await notifyFileMgrEmbeddingConfigChanged(before, after);

        expect(callWorker).toHaveBeenCalledWith('filemgr', 'embeddingConfigChanged');
    });

    test('custom_headers 键顺序变化不改变嵌入配置指纹', () => {
        const base = settings('test-embed');
        const first = {
            ...base,
            models: [
                {
                    ...base.models[0],
                    custom_headers: { 'X-First': '1', 'X-Second': '2' }
                }
            ]
        };
        const reordered = {
            ...base,
            models: [
                {
                    ...base.models[0],
                    custom_headers: { 'X-Second': '2', 'X-First': '1' }
                }
            ]
        };
        expect(embeddingConfigSignature(reordered)).toBe(embeddingConfigSignature(first));
    });

    test('嵌入模型 timeout 变化会改变指纹并通知 filemgr worker', async () => {
        const before = settings('test-embed');
        const after = {
            ...before,
            models: [{ ...before.models[0], timeout: 60 }]
        };
        expect(embeddingConfigSignature(after)).not.toBe(embeddingConfigSignature(before));

        const callWorker = jest.spyOn(ApplicationRegistry, 'callWorker').mockResolvedValue({ status: 'ok' });
        await notifyFileMgrEmbeddingConfigChanged(before, after);

        expect(callWorker).toHaveBeenCalledWith('filemgr', 'embeddingConfigChanged');
    });

    test('默认嵌入模型引用 builtin_models 时指纹包含内置模型字段', () => {
        const before = {
            default_embedding_model: 'builtin/embed',
            models: [],
            providers: [],
            builtin_models: [
                {
                    alias: 'builtin/embed',
                    provider_name: 'fixture',
                    model_name: 'embed-a',
                    model_type: 'embedding'
                }
            ]
        };
        const after = {
            ...before,
            builtin_models: [{ ...before.builtin_models[0], model_name: 'embed-b' }]
        };
        expect(embeddingConfigSignature(after)).not.toBe(embeddingConfigSignature(before));
    });

    test('callWorker 抛错时记录告警', async () => {
        jest.spyOn(ApplicationRegistry, 'callWorker').mockRejectedValue(new Error('worker offline'));
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});

        await notifyFileMgrEmbeddingConfigChanged(settings('test-embed'), settings(''));

        expect(warn).toHaveBeenCalledWith('[filemgr] failed to sync embedding config change: worker offline');
    });
});
