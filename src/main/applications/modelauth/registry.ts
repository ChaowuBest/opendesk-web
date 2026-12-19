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

import { Setting, type SettingData } from '../../utils/setting.js';
import type {
    PluginAuthModel,
    PluginCommercialModelProvider,
    PluginModelProvider,
    PluginModelProviderProtocol
} from '../../../../packages/plugin-sdk/src/index.js';

/** OAuth provider 在设置里使用的占位密钥；真实凭据由插件在 chat.headers 中注入 */
export const MODEL_AUTH_PLACEHOLDER_API_KEY = 'opendesk-oauth';

export type RegisteredModelProvider = PluginModelProvider | PluginCommercialModelProvider;

export interface ModelAuthRecord {
    pluginId: string;
    /** 由内置应用（而非插件）注册：插件 reconcile 清理时不随插件停用被回收 */
    applicationOwned: boolean;
    provider: RegisteredModelProvider;
    models: readonly PluginAuthModel[];
}

export interface ModelAuthChangeListener {
    (): void;
}

const PROVIDER_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9._-]*$/;
const DEFAULT_MODEL_FIELDS = [
    'default_model',
    'default_quick_model',
    'default_embedding_model',
    'default_reranker_model',
    'default_intent_parsing_model',
    'default_vision_model'
] as const;

function isHttpUrl(value: string): boolean {
    try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
        return false;
    }
}

function assertProvider(provider: RegisteredModelProvider): void {
    if (!provider || typeof provider !== 'object') throw new Error('model_auth.provider_invalid');
    if (!PROVIDER_ID_PATTERN.test(provider.id)) throw new Error(`model_auth.provider_id_invalid:${provider.id}`);
    if (provider.protocol !== 'openai' && provider.protocol !== 'anthropic') {
        throw new Error(`model_auth.provider_protocol_invalid:${provider.id}`);
    }
    if (!isHttpUrl(provider.baseUrl)) throw new Error(`model_auth.provider_base_url_invalid:${provider.id}`);
    if (isCommercialModelProvider(provider)) {
        if (typeof provider.createLoginFlow !== 'function') {
            throw new Error(`model_auth.provider_login_flow_invalid:${provider.id}`);
        }
        if (typeof provider.getStatus !== 'function' || typeof provider.logout !== 'function') {
            throw new Error(`model_auth.provider_method_invalid:${provider.id}`);
        }
        if (!Array.isArray(provider.loginMethods) || provider.loginMethods.length === 0) {
            throw new Error(`model_auth.provider_login_methods_invalid:${provider.id}`);
        }
        const methodIds = new Set<string>();
        for (const method of provider.loginMethods) {
            if (!PROVIDER_ID_PATTERN.test(method.id) || methodIds.has(method.id)) {
                throw new Error(`model_auth.provider_login_methods_invalid:${provider.id}`);
            }
            if (method.type !== 'browser' && method.type !== 'device-code') {
                throw new Error(`model_auth.provider_login_methods_invalid:${provider.id}`);
            }
            methodIds.add(method.id);
        }
    }
    assertModels(provider.id, provider.models);
}

/** 是否提供账号登录能力；纯插件 ModelProvider 只同步 provider/model。 */
export function isCommercialModelProvider(
    provider: RegisteredModelProvider
): provider is PluginCommercialModelProvider {
    return (
        'loginMethods' in provider || 'createLoginFlow' in provider || 'getStatus' in provider || 'logout' in provider
    );
}

function assertModels(providerId: string, models: readonly PluginAuthModel[]): void {
    if (!Array.isArray(models)) {
        throw new Error(`model_auth.provider_models_invalid:${providerId}`);
    }
    const aliases = new Set<string>();
    for (const model of models) {
        if (!model || typeof model.alias !== 'string' || !model.alias.trim()) {
            throw new Error(`model_auth.provider_models_invalid:${providerId}`);
        }
        if (!PROVIDER_ID_PATTERN.test(model.alias) || aliases.has(model.alias)) {
            throw new Error(`model_auth.provider_model_alias_invalid:${providerId}:${model.alias}`);
        }
        if (typeof model.modelName !== 'string' || !model.modelName.trim()) {
            throw new Error(`model_auth.provider_model_name_invalid:${providerId}:${model.alias}`);
        }
        aliases.add(model.alias);
    }
}

/** 模型在设置里的全局别名 */
export function modelAuthAlias(providerId: string, alias: string): string {
    return `${providerId}/${alias}`;
}

function toProviderRecord(
    pluginId: string,
    provider: RegisteredModelProvider,
    existing: SettingData['providers'][number] | undefined
): SettingData['providers'][number] {
    return {
        name: provider.id,
        provider_type: provider.protocol as PluginModelProviderProtocol,
        base_url: provider.baseUrl,
        api_key:
            existing?.api_key && existing.api_key !== MODEL_AUTH_PLACEHOLDER_API_KEY
                ? existing.api_key
                : MODEL_AUTH_PLACEHOLDER_API_KEY,
        no_proxy: existing?.no_proxy ?? false,
        no_ssl: existing?.no_ssl ?? false,
        enabled: existing?.enabled ?? true,
        auth_provider: provider.id,
        auth_plugin_id: pluginId
    };
}

function toModelRecord(providerId: string, model: PluginAuthModel): SettingData['models'][number] {
    const modelType = model.modelType === 'embedding' ? 'embedding' : 'chat';
    return {
        alias: modelAuthAlias(providerId, model.alias),
        provider_name: providerId,
        model_name: model.modelName,
        model_type: modelType,
        auto_parse_think_tags: false,
        ...(modelType === 'chat' && model.reasoningEffort ? { reasoning_effort: model.reasoningEffort } : {}),
        ...(model.contextLength && model.contextLength > 0 ? { context_length: model.contextLength } : {}),
        ...(model.maxOutputTokens && model.maxOutputTokens > 0 ? { max_output_tokens: model.maxOutputTokens } : {}),
        ...(model.vision !== undefined ? { vision: model.vision } : {})
    } as SettingData['models'][number];
}

function syncProviderToSetting(
    pluginId: string,
    provider: RegisteredModelProvider,
    models: readonly PluginAuthModel[]
): void {
    Setting.getInstance().updateAndSave((draft) => {
        const existingIndex = draft.providers.findIndex((candidate) => candidate.name === provider.id);
        const existing = existingIndex >= 0 ? draft.providers[existingIndex] : undefined;
        if (existing && existing.auth_provider !== provider.id) {
            throw new Error(`model_auth.provider_name_conflict:${provider.id}`);
        }

        const providerRecord = toProviderRecord(pluginId, provider, existing);
        if (existingIndex >= 0) {
            draft.providers[existingIndex] = providerRecord;
        } else {
            draft.providers.push(providerRecord);
        }

        const nextAliases = new Set(models.map((model) => modelAuthAlias(provider.id, model.alias)));
        draft.models = draft.models.filter(
            (model) => model.provider_name !== provider.id || nextAliases.has(model.alias)
        );

        for (const model of models) {
            const alias = modelAuthAlias(provider.id, model.alias);
            const modelIndex = draft.models.findIndex((candidate) => candidate.alias === alias);
            if (modelIndex >= 0 && draft.models[modelIndex].provider_name !== provider.id) {
                throw new Error(`model_auth.model_alias_conflict:${alias}`);
            }
            const modelRecord = toModelRecord(provider.id, model);
            if (modelIndex >= 0) {
                draft.models[modelIndex] = modelRecord;
            } else {
                draft.models.push(modelRecord);
            }
        }
    });
}

/** 从设置里清掉某个由模型认证托管（auth_provider 匹配）的供应商及其模型、关联默认模型 */
export function removeProviderFromSetting(providerId: string): void {
    Setting.getInstance().updateAndSave((draft) => {
        const target = draft.providers.find((candidate) => candidate.name === providerId);
        // 用户可能已经把该 provider 改成普通 API Key 配置，此时保留用户改动。
        if (!target || target.auth_provider !== providerId) return;

        const removedAliases = new Set(
            draft.models.filter((model) => model.provider_name === providerId).map((model) => model.alias)
        );
        draft.providers = draft.providers.filter((provider) => provider.name !== providerId);
        draft.models = draft.models.filter((model) => model.provider_name !== providerId);
        for (const field of DEFAULT_MODEL_FIELDS) {
            if (removedAliases.has(draft[field])) {
                draft[field] = '';
            }
        }
    });
}

export class ModelAuthRegistry {
    private readonly records = new Map<string, ModelAuthRecord>();
    private readonly listeners = new Set<ModelAuthChangeListener>();

    register(pluginId: string, provider: RegisteredModelProvider): () => void {
        return this.registerWithOwner(pluginId, provider, false);
    }

    /**
     * 由内置应用注册模型供应商（非插件）。与插件注册走同一套设置同步，
     * 但插件 reconcile 清理时不会把应用托管的 provider 当作已停用插件回收。
     */
    registerApplication(applicationBundleName: string, provider: RegisteredModelProvider): () => void {
        return this.registerWithOwner(applicationBundleName, provider, true);
    }

    private registerWithOwner(
        ownerId: string,
        provider: RegisteredModelProvider,
        applicationOwned: boolean
    ): () => void {
        assertProvider(provider);
        if (this.records.has(provider.id)) {
            throw new Error(`model_auth.provider_duplicate:${provider.id}`);
        }

        const record: ModelAuthRecord = { pluginId: ownerId, applicationOwned, provider, models: [...provider.models] };
        // 先落设置：命名冲突等错误应让插件启动失败，而不是留下半注册状态。
        syncProviderToSetting(ownerId, provider, record.models);
        this.records.set(provider.id, record);
        this.notify();

        return () => {
            const current = this.records.get(provider.id);
            if (current !== record) return;
            this.records.delete(provider.id);
            // 设置里的 provider/model 不在这里删除：宿主退出/重载也会释放注册，
            // 删掉会丢失用户默认模型选择。由 reconcile 在插件真正停用后清理。
            this.notify();
        };
    }

    get(providerId: string): ModelAuthRecord | undefined {
        return this.records.get(providerId);
    }

    list(): ModelAuthRecord[] {
        return Array.from(this.records.values());
    }

    updateModels(providerId: string, models: readonly PluginAuthModel[]): void {
        const record = this.records.get(providerId);
        if (!record) throw new Error(`model_auth.provider_not_found:${providerId}`);
        assertModels(providerId, models);
        syncProviderToSetting(record.pluginId, record.provider, models);
        record.models = [...models];
        this.notify();
    }

    /**
     * 插件宿主初始化/差量启停完成后调用：清理已停用插件的 provider 与模型。
     * 正常退出/重载不会走到这里，因此用户的默认模型选择得以保留。
     */
    reconcile(activePluginIds: ReadonlySet<string>): void {
        const removedProviders: string[] = [];
        const applicationProviderIds = new Set<string>();
        for (const [providerId, record] of this.records) {
            if (record.applicationOwned) {
                applicationProviderIds.add(providerId);
                continue;
            }
            if (!activePluginIds.has(record.pluginId)) {
                this.records.delete(providerId);
                removedProviders.push(providerId);
            }
        }
        if (removedProviders.length > 0) this.notify();

        const staleProviders = Setting.getInstance()
            .getData()
            .providers.filter(
                (provider) =>
                    provider.auth_provider !== undefined &&
                    !applicationProviderIds.has(provider.auth_provider) &&
                    (provider.auth_plugin_id === undefined || !activePluginIds.has(provider.auth_plugin_id))
            );
        for (const provider of staleProviders) {
            removeProviderFromSetting(provider.name);
        }
    }

    onChange(listener: ModelAuthChangeListener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private notify(): void {
        for (const listener of [...this.listeners]) {
            try {
                listener();
            } catch {
                // 监听器异常不影响注册/注销流程
            }
        }
    }
}

export const modelAuthRegistry = new ModelAuthRegistry();
