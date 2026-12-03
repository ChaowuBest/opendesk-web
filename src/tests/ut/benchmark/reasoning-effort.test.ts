import { afterEach, expect, jest, test } from '@jest/globals';
import { BenchmarkApplication } from '../../../main/applications/benchmark/app.js';
import { Setting } from '../../../main/utils/setting.js';

afterEach(() => {
    Setting.clearCache();
});

test('the benchmark catalog and submission agree on Google reasoning effort', async () => {
    Setting.updateInstanceData({
        default_model: 'google-flash',
        providers: [
            { name: 'google', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai/' },
            { name: 'gateway', base_url: 'https://gateway.example/v1' }
        ],
        models: [
            {
                alias: 'google-flash',
                provider_name: 'google',
                model_name: 'gemini-3.6-flash',
                reasoning_effort: 'max'
            },
            {
                alias: 'gateway-flash',
                provider_name: 'gateway',
                model_name: 'gemini-3.6-flash',
                reasoning_effort: 'max'
            }
        ]
    });
    const app = new BenchmarkApplication();
    const startRun = jest.fn(async (_options: unknown) => 'run');
    (app as unknown as { manager: { startRun: typeof startRun } }).manager = { startRun };
    const models = await app.listModels();
    expect(models[0]).toMatchObject({ defaultEffort: '', efforts: ['', 'low', 'medium', 'high'] });
    expect(models[1]).toMatchObject({ defaultEffort: 'max', efforts: ['', 'none', 'low', 'medium', 'high', 'max'] });

    const request = { datasetId: 'fixture', concurrency: 1, runModel: 'google-flash', verifyModel: 'gateway-flash' };
    await expect(app.startRun({ ...request, runModelEffort: 'max' })).rejects.toThrow();
    expect(startRun).not.toHaveBeenCalled();
    await expect(app.startRun({ ...request, runModelEffort: 'high', verifyModelEffort: 'max' })).resolves.toBe('run');
    expect(startRun).toHaveBeenCalledWith(
        expect.objectContaining({ runModelEffort: 'high', verifyModelEffort: 'max' })
    );
});

test('reruns a historical case with its recorded effort', async () => {
    Setting.updateInstanceData({
        providers: [{ name: 'google', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai/' }],
        models: [{ alias: 'flash', model_name: 'gemini-3.6-flash', provider_name: 'google' }]
    });
    const app = new BenchmarkApplication();
    const startRun = jest.fn(async () => 'old-run');
    (app as any).manager = {
        startRun,
        getRun: () => ({
            datasetId: 'fixture',
            runModel: 'flash',
            verifyModel: 'flash',
            runModelEffort: 'max',
            cases: [{ key: 'case' }]
        })
    };

    await expect(app.rerunCase('old-run', 'case')).resolves.toBe('old-run');
    expect(startRun).toHaveBeenCalledWith(
        expect.objectContaining({ appendToRunId: 'old-run', runModelEffort: 'max', caseKeys: ['case'] })
    );
});
