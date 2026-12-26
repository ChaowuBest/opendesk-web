import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { getSettingsForSave } from '../../../main/applications/settings/renderer-snapshot.js';
import { Setting } from '../../../main/utils/setting.js';
import { QuickPassHelper } from '../../../main/utils/quickpass.js';

const workspace = mkdtempSync(path.join(tmpdir(), 'opendesk-settings-application-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));
const notifyWorkerSettingUpdate = jest.fn<(...args: unknown[]) => Promise<void>>();
const callWorker = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const clearAdapterCache = jest.fn();
const onNetworkConfigChanged = jest.fn<() => Promise<void>>();
const reloadTelemetry = jest.fn<() => Promise<void>>();
const setDebugMode = jest.fn();
const warn = jest.fn();
const getApplication = jest.fn();
const isApplicationDisabled = jest.fn(() => false);
jest.unstable_mockModule('../../../main/applications/registry.js', () => ({
    ApplicationRegistry: { callWorker, getApplication },
    notifyWorkerSettingUpdate
}));
jest.unstable_mockModule('../../../common/features/manager.js', () => ({
    getFeatureManager: () => ({ isApplicationDisabled })
}));
jest.unstable_mockModule('../../../main/aikernel/llm.js', () => ({ LLM: { clearAdapterCache } }));
jest.unstable_mockModule('../../../main/utils/proxy-env.js', () => ({ onNetworkConfigChanged }));
jest.unstable_mockModule('../../../main/telemetry/index.js', () => ({ reloadTelemetry }));
jest.unstable_mockModule('../../../main/utils/logger.js', () => ({ logger: { warn }, setDebugMode }));
const { saveSettingObject, saveModelSettings, importQuickPassConfiguration, completeAgentMigration } =
    await import('../../../main/applications/settings/service.js');

describe('shared settings application', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        notifyWorkerSettingUpdate.mockResolvedValue(undefined);
        callWorker.mockResolvedValue(undefined);
        onNetworkConfigChanged.mockResolvedValue(undefined);
        reloadTelemetry.mockResolvedValue(undefined);
        Setting.updateInstanceData({ default_workspace: '' });
    });

    afterEach(() => {
        jest.restoreAllMocks();
        Setting.clearCache();
    });

    test('concurrent model preference and order changes do not overwrite each other or hidden models', async () => {
        const model = (alias: string, provider_name = 'api') => ({
            alias,
            provider_name,
            model_name: alias,
            model_type: 'chat'
        });
        Setting.updateInstanceData({
            providers: [{ name: 'api' }, { name: 'oauth', auth_provider: 'oauth' }],
            models: [model('A'), model('hidden', 'oauth'), model('B'), model('C')],
            default_model: 'A'
        });
        const setting = Setting.getInstance();
        const save = jest.spyOn(setting, 'save').mockImplementation(() => {});
        let release!: () => void;
        notifyWorkerSettingUpdate.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    release = resolve;
                })
        );
        const options = { applyTheme: jest.fn() };
        const preference = saveModelSettings(
            { kind: 'preference', alias: 'B', useAsDefault: true, reasoningEffort: 'high' },
            options
        );
        const order = await saveModelSettings(
            {
                kind: 'order',
                expected: ['A', 'B', 'C'].map((alias) => [alias, 'api', alias, 'chat']),
                permutation: [1, 2, 0]
            },
            options
        );
        release();
        expect(await preference).toMatchObject({ status: 'ok' });
        expect(order).toMatchObject({ status: 'ok', data: { default_model: 'B' } });
        expect(setting.getData().models.map((item) => item.alias)).toEqual(['B', 'hidden', 'C', 'A']);
        expect(setting.getData().models[0]).toMatchObject({ alias: 'B', reasoning_effort: 'high' });
        expect(save).toHaveBeenCalledTimes(2);
    });

    test('rejects a chat default that Worker normalization would clear, without writing any changes', async () => {
        const chat = (alias: string, model_name: string) => ({
            alias,
            model_name,
            provider_name: 'api',
            model_type: 'chat'
        });
        Setting.updateInstanceData({
            providers: [{ name: 'api' }],
            models: [
                chat('current', 'current'),
                chat('duplicate', 'chat'),
                { alias: 'duplicate', provider_name: 'api', model_name: 'embedding', model_type: 'embedding' }
            ],
            default_model: 'current'
        });
        const setting = Setting.getInstance();
        const save = jest.spyOn(setting, 'save').mockImplementation(() => {});
        const before = structuredClone(setting.getData());
        const result = await saveModelSettings(
            {
                kind: 'preference',
                alias: 'duplicate',
                useAsDefault: true,
                reasoningEffort: 'high'
            },
            {}
        );

        expect(result).toMatchObject({ status: 'error' });
        expect(setting.getData()).toEqual(before);
        expect(save).not.toHaveBeenCalled();
        expect(notifyWorkerSettingUpdate).not.toHaveBeenCalled();

        const effortOnly = await saveModelSettings(
            {
                kind: 'preference',
                alias: 'duplicate',
                useAsDefault: false,
                reasoningEffort: 'high'
            },
            {}
        );
        expect(effortOnly).toMatchObject({ status: 'ok', data: { default_model: 'current' } });
        expect(setting.getData().models[1]).toMatchObject({ reasoning_effort: 'high' });
        expect(save).toHaveBeenCalledTimes(1);
    });

    test('rejects an order that changes which duplicate alias the runtime resolves', async () => {
        Setting.updateInstanceData({
            providers: [{ name: 'p' }, { name: 'q' }],
            models: [
                { alias: 'same', provider_name: 'p', model_name: 'first', model_type: 'chat' },
                { alias: 'same', provider_name: 'q', model_name: 'second', model_type: 'chat' }
            ],
            default_model: 'same'
        });
        const setting = Setting.getInstance();
        const save = jest.spyOn(setting, 'save').mockImplementation(() => {});
        const result = await saveModelSettings(
            {
                kind: 'order',
                expected: [
                    ['same', 'p', 'first', 'chat'],
                    ['same', 'q', 'second', 'chat']
                ],
                permutation: [1, 0]
            },
            {}
        );
        expect(result).toMatchObject({ status: 'error' });
        expect(save).not.toHaveBeenCalled();
        expect(setting.getData().models.map((model) => model.model_name)).toEqual(['first', 'second']);
    });

    test('saves before applying settings and preserves the detailed result contract', async () => {
        const applyTheme = jest.fn();
        notifyWorkerSettingUpdate.mockImplementation(async (data, options) => {
            expect(Setting.getInstance().getData().default_workspace).toBe(workspace);
            expect(data).toMatchObject({ default_workspace: workspace });
            expect(options).toEqual({ preferredSystemLanguages: ['zh-CN'] });
        });
        const result = await saveSettingObject(
            { ...Setting.getInstance().getData(), default_workspace: workspace },
            { applyTheme, preferredSystemLanguages: ['zh-CN'] }
        );

        expect(result).toMatchObject({ status: 'ok', data: { default_workspace: workspace }, sideEffectFailures: [] });
        expect(clearAdapterCache).toHaveBeenCalledTimes(1);
        expect(applyTheme).toHaveBeenCalledTimes(1);
        expect(callWorker).toHaveBeenCalledWith('filemgr', 'workspaceChanged', workspace);
    });

    test('a persistence failure runs no application steps', async () => {
        const applyTheme = jest.fn();
        jest.spyOn(Setting.getInstance(), 'setData').mockImplementation(() => {
            throw new Error('disk full');
        });

        expect(await saveSettingObject({}, { applyTheme })).toEqual({ status: 'error', message: 'disk full' });
        expect(clearAdapterCache).not.toHaveBeenCalled();
        expect(notifyWorkerSettingUpdate).not.toHaveBeenCalled();
        expect(applyTheme).not.toHaveBeenCalled();
        expect(onNetworkConfigChanged).not.toHaveBeenCalled();
    });

    test('worker synchronization reads the latest settings after an overlapping save', async () => {
        let resumeCache!: () => void;
        clearAdapterCache.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    resumeCache = resolve;
                })
        );
        const firstSave = saveSettingObject(
            { ...Setting.getInstance().getData(), default_workspace: workspace },
            { applyTheme: () => undefined }
        );
        Setting.getInstance().setData({ ...Setting.getInstance().getData(), default_workspace: '' });
        resumeCache();

        await firstSave;

        expect(notifyWorkerSettingUpdate).toHaveBeenCalledWith(
            expect.objectContaining({ default_workspace: '' }),
            expect.any(Object)
        );
    });

    test('an older save applies the latest debug value and returns the current settings', async () => {
        let resumeFirst!: () => void;
        let firstStarted!: () => void;
        const started = new Promise<void>((resolve) => {
            firstStarted = resolve;
        });
        notifyWorkerSettingUpdate.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    resumeFirst = resolve;
                    firstStarted();
                })
        );
        const initial = Setting.getInstance().getData();
        const first = saveSettingObject(
            { ...initial, debug: { ...initial.debug, debug_log: true } },
            { applyTheme: () => undefined }
        );
        await started;
        await saveSettingObject(
            { ...Setting.getInstance().getData(), debug: { ...initial.debug, debug_log: false } },
            { applyTheme: () => undefined }
        );
        resumeFirst();
        const result = await first;

        expect(Setting.getInstance().getData().debug.debug_log).toBe(false);
        expect(setDebugMode).toHaveBeenLastCalledWith(false);
        expect(result).toMatchObject({ status: 'ok', data: { debug: { debug_log: false } } });
    });

    test('worker synchronization resolves host languages after earlier save steps finish', async () => {
        let resumeCache!: () => void;
        let languages = ['en-US'];
        clearAdapterCache.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    resumeCache = resolve;
                })
        );
        const saving = saveSettingObject(Setting.getInstance().getData(), {
            applyTheme: () => undefined,
            preferredSystemLanguages: ['en-US'],
            getPreferredSystemLanguages: () => languages
        });
        languages = ['zh-CN'];
        resumeCache();
        await saving;

        expect(notifyWorkerSettingUpdate).toHaveBeenCalledWith(expect.any(Object), {
            preferredSystemLanguages: ['zh-CN']
        });
    });

    test('an older settings save cannot restore an obsolete workspace marker', async () => {
        let resumeFirst!: () => void;
        let firstStarted!: () => void;
        const started = new Promise<void>((resolve) => {
            firstStarted = resolve;
        });
        notifyWorkerSettingUpdate.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    resumeFirst = resolve;
                    firstStarted();
                })
        );
        const first = saveSettingObject(
            { ...Setting.getInstance().getData(), default_workspace: workspace },
            { applyTheme: () => undefined }
        );
        await started;
        const newerWorkspace = path.join(workspace, 'newer');
        await saveSettingObject(
            { ...Setting.getInstance().getData(), default_workspace: newerWorkspace },
            { applyTheme: () => undefined }
        );
        resumeFirst();
        await first;

        expect(Setting.getInstance().getData().default_workspace).toBe(newerWorkspace);
        expect(callWorker).toHaveBeenLastCalledWith('filemgr', 'workspaceChanged', newerWorkspace);
    });

    test('a saved setting remains successful and later steps run after blocking failures', async () => {
        notifyWorkerSettingUpdate.mockRejectedValue(new Error('worker offline'));
        const applyTheme = jest.fn(async () => {
            throw new Error('theme unavailable');
        });

        const result = await saveSettingObject(
            { ...Setting.getInstance().getData(), default_workspace: workspace },
            { applyTheme }
        );

        expect(result).toMatchObject({
            status: 'ok',
            data: { default_workspace: workspace },
            sideEffectFailures: [
                { label: 'worker-settings-sync', message: 'worker offline' },
                { label: 'theme-apply', message: 'theme unavailable' }
            ]
        });
        expect(callWorker).toHaveBeenCalledWith('filemgr', 'workspaceChanged', workspace);
    });

    test('only applies debug mode when the saved value changes', async () => {
        const current = Setting.getInstance().getData();
        await saveSettingObject(current, { applyTheme: () => undefined });
        expect(setDebugMode).not.toHaveBeenCalled();

        await saveSettingObject(
            { ...current, debug: { ...current.debug, debug_log: true } },
            { applyTheme: () => undefined }
        );
        expect(setDebugMode).toHaveBeenCalledWith(true);
    });

    test('proxy and changed telemetry run in the background without delaying the save', async () => {
        let releaseProxy!: () => void;
        onNetworkConfigChanged.mockReturnValue(
            new Promise<void>((resolve) => {
                releaseProxy = resolve;
            })
        );
        const current = Setting.getInstance().getData();
        const result = await saveSettingObject(
            {
                ...current,
                telemetry: {
                    ...current.telemetry,
                    opentelemetry: { endpoints: [{ name: 'test', url: 'http://localhost:4318' }] }
                }
            },
            { applyTheme: () => undefined }
        );

        expect(result.status).toBe('ok');
        expect(onNetworkConfigChanged).toHaveBeenCalledTimes(1);
        expect(reloadTelemetry).not.toHaveBeenCalled();
        releaseProxy();
        await new Promise(setImmediate);
        expect(reloadTelemetry).toHaveBeenCalledTimes(1);
    });

    test('does not reload unchanged telemetry or emit duplicate setting callbacks', async () => {
        const callback = jest.fn();
        Setting.afterSetDataCallbacks.push(callback);
        try {
            await saveSettingObject(Setting.getInstance().getData(), { applyTheme: () => undefined });
            await new Promise(setImmediate);
            expect(reloadTelemetry).not.toHaveBeenCalled();
            expect(callback).toHaveBeenCalledTimes(1);
        } finally {
            Setting.afterSetDataCallbacks.splice(Setting.afterSetDataCallbacks.indexOf(callback), 1);
        }
    });

    test('imports a wrapped QuickPass and synchronizes the resulting settings', async () => {
        const quickpass = QuickPassHelper.exportQuickPass(
            'Shared settings',
            JSON.stringify({ default_workspace: workspace })
        );
        const wrapped = `  ${quickpass.slice(0, 20)}\n${quickpass.slice(20)}  `;

        expect(await importQuickPassConfiguration(wrapped, { preferredSystemLanguages: ['en-US'] })).toEqual({
            status: 'ok',
            data: { name: 'Shared settings', hasApplications: false }
        });
        expect(notifyWorkerSettingUpdate).toHaveBeenCalledWith(
            expect.objectContaining({ default_workspace: workspace }),
            { preferredSystemLanguages: ['en-US'] }
        );
        expect(clearAdapterCache).not.toHaveBeenCalled();
        expect(onNetworkConfigChanged).not.toHaveBeenCalled();
    });

    test('reports an invalid QuickPass without applying settings', async () => {
        expect(await importQuickPassConfiguration('invalid')).toMatchObject({
            status: 'error',
            message: expect.any(String)
        });
        expect(notifyWorkerSettingUpdate).not.toHaveBeenCalled();
    });

    test('preserves the existing QuickPass error result when worker synchronization fails', async () => {
        notifyWorkerSettingUpdate.mockRejectedValue(new Error('worker offline'));
        const quickpass = QuickPassHelper.exportQuickPass(
            'Shared settings',
            JSON.stringify({ default_workspace: workspace })
        );

        expect(await importQuickPassConfiguration(quickpass)).toEqual({ status: 'error', message: 'worker offline' });
        expect(Setting.getInstance().getData().default_workspace).toBe(workspace);
    });
});

test('Electron adds resolved locale to the shared save result and supplies the theme adapter', async () => {
    const mainSource = readFileSync(new URL('../../../main/main.ts', import.meta.url), 'utf8');
    expect(mainSource).toContain('applyTheme: () => getMainThemeService().applyFromSettings()');
    expect(mainSource).toContain('getPreferredSystemLanguages: getPreferredSystemLanguagesForLocale');

    const source = readFileSync(new URL('../../../main/handlers/setting.ts', import.meta.url), 'utf8');
    const start = source.indexOf("register('setting:saveSettingObject'");
    const end = source.indexOf("register('", start + 1);
    const stored = { debug: { experimental_features: { account: true } } };
    const handle = jest.fn();
    const applyTheme = jest.fn();
    const save = jest.fn(
        async (
            data: unknown,
            options: { applyTheme: () => unknown; getPreferredSystemLanguages?: () => readonly string[] }
        ) => {
            expect(data).toEqual({ default_workspace: workspace, debug: stored.debug });
            await options.applyTheme();
            expect(options.getPreferredSystemLanguages?.()).toEqual(['zh-CN']);
            return { status: 'ok', data: { default_workspace: workspace }, sideEffectFailures: [] };
        }
    );
    runInNewContext(
        ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
            .outputText,
        {
            register: handle,
            Setting: { getInstance: () => ({ getData: () => stored }) },
            getSettingsForSave,
            saveSettingObject: save,
            getPreferredSystemLanguages: () => ['zh-CN'],
            applyTheme,
            rendererSettingsSnapshot: (data: object) => ({ ...data, resolved_locale: 'zh-cn' })
        }
    );
    const handler = handle.mock.calls[0][1] as (...args: unknown[]) => Promise<unknown>;

    const input = {
        default_workspace: workspace,
        experimental_features_masked: true,
        debug: { experimental_features: { account: false } }
    };
    expect(await handler({}, input)).toMatchObject({
        status: 'ok',
        data: { resolved_locale: 'zh-cn' }
    });
    expect(applyTheme).toHaveBeenCalledTimes(1);
});

describe('completeAgentMigration', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        isApplicationDisabled.mockReturnValue(false);
        getApplication.mockReset();
        callWorker.mockResolvedValue({ status: 'ok' });
    });

    test('refreshes skill runtime in main, subscribers and worker without rewriting settings.json', async () => {
        const refresh = jest.fn(async () => ({ count: 1, errors: [] }));
        const sendEventToSubscribers = jest.fn();
        getApplication.mockReturnValue({ refresh, sendEventToSubscribers });
        const save = jest.spyOn(Setting.getInstance(), 'save');

        const result = await completeAgentMigration({ skills: true });
        expect(result).toEqual({ status: 'ok' });
        expect(getApplication).toHaveBeenCalledWith('skillmgr');
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(sendEventToSubscribers).toHaveBeenCalledWith('skillsChanged');
        expect(callWorker).toHaveBeenCalledWith('skillmgr', 'refresh');
        expect(save).not.toHaveBeenCalled();
        save.mockRestore();
    });

    test('skips refresh when no skills were imported, skillmgr is disabled or not registered', async () => {
        expect(await completeAgentMigration({ skills: false })).toEqual({ status: 'ok' });
        expect(getApplication).not.toHaveBeenCalled();
        expect(callWorker).not.toHaveBeenCalled();

        isApplicationDisabled.mockReturnValue(true);
        expect(await completeAgentMigration({ skills: true })).toEqual({ status: 'ok' });
        expect(getApplication).not.toHaveBeenCalled();

        isApplicationDisabled.mockReturnValue(false);
        getApplication.mockReturnValue(undefined);
        expect(await completeAgentMigration({ skills: true })).toEqual({ status: 'ok' });
        expect(callWorker).not.toHaveBeenCalled();
    });

    test('rejects invalid payload and keeps already-imported data successful when refresh throws', async () => {
        expect(await completeAgentMigration({ skills: 'yes' })).toMatchObject({ status: 'error' });
        expect(getApplication).not.toHaveBeenCalled();

        const refresh = jest.fn(() => {
            throw new Error('refresh failed');
        });
        getApplication.mockReturnValue({ refresh, sendEventToSubscribers: jest.fn() });
        expect(await completeAgentMigration({ skills: true })).toEqual({ status: 'ok' });
        expect(warn).toHaveBeenCalled();
        expect(callWorker).toHaveBeenCalledWith('skillmgr', 'refresh');
    });

    test('does not keep the migration waiting when the skill worker never replies', async () => {
        getApplication.mockReturnValue({
            refresh: jest.fn(async () => ({ count: 1, errors: [] })),
            sendEventToSubscribers: jest.fn()
        });
        callWorker.mockReturnValue(new Promise(() => {}));
        jest.useFakeTimers();
        try {
            const pending = completeAgentMigration({ skills: true });
            await jest.advanceTimersByTimeAsync(10_000);
            expect(await pending).toEqual({ status: 'ok' });
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('no reply in 10000ms'));
        } finally {
            jest.useRealTimers();
        }
    });
});
