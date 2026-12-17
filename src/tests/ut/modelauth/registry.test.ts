import { Setting } from '../../../main/utils/setting.js';
import {
    MODEL_AUTH_PLACEHOLDER_API_KEY,
    ModelAuthRegistry,
    modelAuthAlias
} from '../../../main/applications/modelauth/registry.js';
import type { PluginAuthProvider, PluginModelProvider } from '../../../../packages/plugin-sdk/src/index.js';

function createProvider(overrides: Partial<PluginAuthProvider> = {}): PluginAuthProvider {
    return {
        id: 'example-auth',
        displayName: { en: 'Example Auth', zh: '示例登录' },
        protocol: 'openai',
        baseUrl: 'https://api.example.com/v1',
        models: [
            {
                alias: 'chat',
                modelName: 'example-chat',
                contextLength: 128000,
                maxOutputTokens: 16384,
                vision: true
            }
        ],
        loginMethods: [{ id: 'device', type: 'device-code', displayName: { en: 'Device code', zh: '设备码' } }],
        createLoginFlow: async () => ({
            getState: () => ({ status: 'ready' }),
            cancel: async () => undefined
        }),
        getStatus: () => ({ loggedIn: false }),
        logout: async () => undefined,
        ...overrides
    };
}

function resetSetting(): void {
    Setting.getInstance().setData({});
}

describe('ModelAuthRegistry', () => {
    beforeEach(() => {
        resetSetting();
    });

    afterEach(() => {
        resetSetting();
    });

    test('注册 provider 时同步 provider 与模型到设置', () => {
        const registry = new ModelAuthRegistry();
        const dispose = registry.register('plugin-example', createProvider());

        const data = Setting.getInstance().getData();
        const provider = data.providers.find((candidate) => candidate.name === 'example-auth');
        expect(provider).toMatchObject({
            name: 'example-auth',
            provider_type: 'openai',
            base_url: 'https://api.example.com/v1',
            api_key: MODEL_AUTH_PLACEHOLDER_API_KEY,
            auth_provider: 'example-auth',
            auth_plugin_id: 'plugin-example'
        });

        const model = data.models.find((candidate) => candidate.alias === modelAuthAlias('example-auth', 'chat'));
        expect(model).toMatchObject({
            alias: 'example-auth/chat',
            provider_name: 'example-auth',
            model_name: 'example-chat',
            model_type: 'chat',
            context_length: 128000,
            max_output_tokens: 16384,
            vision: true
        });

        dispose();
    });

    test('updateModels 替换模型列表并保留 provider 配置', () => {
        const registry = new ModelAuthRegistry();
        registry.register('plugin-example', createProvider());

        registry.updateModels('example-auth', [
            { alias: 'fast', modelName: 'example-fast' },
            { alias: 'smart', modelName: 'example-smart', reasoningEffort: 'high' }
        ]);

        const data = Setting.getInstance().getData();
        const aliases = data.models
            .filter((candidate) => candidate.provider_name === 'example-auth')
            .map((candidate) => candidate.alias);
        expect(aliases).toEqual(['example-auth/fast', 'example-auth/smart']);
        expect(data.providers.filter((candidate) => candidate.name === 'example-auth')).toHaveLength(1);

        registry.reconcile(new Set());
    });

    test('dispose 保留设置，reconcile 在插件停用后清理', () => {
        const registry = new ModelAuthRegistry();
        const dispose = registry.register('plugin-example', createProvider());
        dispose();

        expect(
            Setting.getInstance()
                .getData()
                .providers.some((candidate) => candidate.name === 'example-auth')
        ).toBe(true);

        registry.reconcile(new Set());
        const data = Setting.getInstance().getData();
        expect(data.providers.some((candidate) => candidate.name === 'example-auth')).toBe(false);
        expect(data.models.some((candidate) => candidate.provider_name === 'example-auth')).toBe(false);
    });

    test('插件未激活时 reconcile 清理遗留的 provider', () => {
        const registry = new ModelAuthRegistry();
        registry.register('plugin-example', createProvider());
        // 模拟进程重启后注册表为空、设置里仍有遗留条目
        const freshRegistry = new ModelAuthRegistry();
        freshRegistry.reconcile(new Set());

        const data = Setting.getInstance().getData();
        expect(data.providers.some((candidate) => candidate.name === 'example-auth')).toBe(false);
        expect(data.models.some((candidate) => candidate.provider_name === 'example-auth')).toBe(false);
    });

    test('应用注册的 provider 不会被插件 reconcile 当作停用插件清理', () => {
        const registry = new ModelAuthRegistry();
        const provider: PluginModelProvider = {
            id: 'local-models',
            displayName: { en: 'Local', zh: '本地' },
            protocol: 'openai',
            baseUrl: 'http://127.0.0.1:18765/v1',
            models: [{ alias: 'bge-m3', modelName: 'bge-m3', modelType: 'embedding' }]
        };
        const dispose = registry.registerApplication('modelcapsule', provider);
        registry.reconcile(new Set());

        const data = Setting.getInstance().getData();
        expect(data.providers.find((candidate) => candidate.name === 'local-models')).toMatchObject({
            auth_provider: 'local-models',
            auth_plugin_id: 'modelcapsule',
            base_url: 'http://127.0.0.1:18765/v1'
        });
        expect(data.models.find((candidate) => candidate.alias === 'local-models/bge-m3')).toMatchObject({
            provider_name: 'local-models',
            model_name: 'bge-m3',
            model_type: 'embedding'
        });

        dispose();
        registry.reconcile(new Set());
        expect(
            Setting.getInstance()
                .getData()
                .providers.some((candidate) => candidate.name === 'local-models')
        ).toBe(false);
    });

    test('重名普通 provider 会让注册失败', () => {
        Setting.getInstance().updateAndSave((draft) => {
            draft.providers.push({
                name: 'example-auth',
                provider_type: 'openai',
                base_url: 'https://manual.example.com/v1',
                api_key: 'sk-manual',
                no_proxy: false,
                no_ssl: false
            });
        });

        const registry = new ModelAuthRegistry();
        expect(() => registry.register('plugin-example', createProvider())).toThrow(
            'model_auth.provider_name_conflict:example-auth'
        );
    });
});
