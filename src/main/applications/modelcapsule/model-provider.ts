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

/**
 * 把 capsule serve 里已安装的模型同步为 OpenDesk 的模型供应商（type=openai 兼容端点），
 * 与内置 provider-kimi / provider-copilot 插件走同一套 ModelAuthRegistry 机制，
 * 已安装的模型因此自动出现在模型设置中并可被选为默认模型。
 */

import type { PluginAuthModel, PluginModelProvider } from '../../../../packages/plugin-sdk/src/index.js';
import {
    modelAuthAlias,
    modelAuthRegistry,
    removeProviderFromSetting,
    type RegisteredModelProvider
} from '../modelauth/registry.js';
import { Setting } from '../../utils/setting.js';
import { CAPSULE_API_KEY, CAPSULE_SERVE_PORT, type CapsuleInstalledModel } from './capsule-server.js';

export const MODELCAPSULE_PROVIDER_ID = 'modelcapsule';

/** 实验性应用开关（debug.experimental_features.applications.modelcapsule，缺省关闭） */
export function isModelCapsuleExperimentalEnabled(): boolean {
    const experimental = Setting.getInstance().getData().debug?.experimental_features;
    return experimental?.applications?.[MODELCAPSULE_PROVIDER_ID] === true;
}

export type CapsuleModelKind = 'chat' | 'embedding';

/** capsule 模型类型 → 设置里的模型类型；非对话/嵌入类型不作为模型注册 */
export function capsuleModelKind(type: unknown): CapsuleModelKind | null {
    if (type === 'chat') return 'chat';
    if (type === 'embedding') return 'embedding';
    return null;
}

/** 模型在 provider 内的本地别名（需满足 ModelAuthRegistry 的别名格式要求） */
export function toCapsuleModelAlias(id: string): string {
    let alias = id.replace(/[^a-zA-Z0-9._-]/g, '-');
    if (!/^[a-zA-Z]/.test(alias)) alias = `m-${alias}`;
    return alias || 'model';
}

/** 模型在设置里的全局别名：`modelcapsule/<alias>` */
export function modelCapsuleSettingAlias(id: string): string {
    return modelAuthAlias(MODELCAPSULE_PROVIDER_ID, toCapsuleModelAlias(id));
}

/** 默认模型配置字段：对话模型写 default_model，嵌入模型写 default_embedding_model */
export function capsuleDefaultModelField(kind: CapsuleModelKind): 'default_model' | 'default_embedding_model' {
    return kind === 'embedding' ? 'default_embedding_model' : 'default_model';
}

function hasVisionInput(value: unknown): boolean {
    if (!value || typeof value !== 'object') return false;
    const input = (value as { input?: unknown }).input;
    return Array.isArray(input) && input.includes('image');
}

/** 已安装模型列表（/v1/models）→ 模型设置同步用的 PluginAuthModel 列表 */
export function installedModelsToPluginAuthModels(installed: readonly CapsuleInstalledModel[]): PluginAuthModel[] {
    const models: PluginAuthModel[] = [];
    const seen = new Set<string>();
    for (const item of installed) {
        const id = typeof item.id === 'string' ? item.id.trim() : '';
        if (!id) continue;
        const kind = capsuleModelKind(item.type);
        if (!kind) continue;
        const alias = toCapsuleModelAlias(id);
        if (seen.has(alias)) continue;
        seen.add(alias);
        const vision = kind === 'chat' && hasVisionInput(item.modalities);
        models.push({
            alias,
            modelName: id,
            modelType: kind,
            ...(vision ? { vision: true } : {})
        });
    }
    return models;
}

/**
 * 复用上次运行同步下来的模型条目：注册时若传空列表，syncProviderToSetting 会把
 * 设置里的 modelcapsule 模型清掉并触发默认模型引用规范化，用户选好的默认模型
 * 会在每次启动时丢失。真实模型列表在 capsule serve 就绪后再同步覆盖。
 */
function existingAuthModelsFromSetting(): PluginAuthModel[] {
    const prefix = `${MODELCAPSULE_PROVIDER_ID}/`;
    const seen = new Set<string>();
    const models: PluginAuthModel[] = [];
    for (const model of Setting.getInstance().getData().models) {
        if (model.provider_name !== MODELCAPSULE_PROVIDER_ID) continue;
        if (!model.alias.startsWith(prefix)) continue;
        const alias = toCapsuleModelAlias(model.alias.slice(prefix.length));
        if (seen.has(alias)) continue;
        seen.add(alias);
        const modelType = model.model_type === 'embedding' ? 'embedding' : 'chat';
        const vision = 'vision' in model && model.vision === true;
        models.push({
            alias,
            modelName: model.model_name,
            modelType,
            ...(modelType === 'chat' && vision ? { vision: true } : {})
        });
    }
    return models;
}

function createLocalModelProvider(): RegisteredModelProvider {
    const provider: PluginModelProvider = {
        id: MODELCAPSULE_PROVIDER_ID,
        displayName: { en: 'LocalModel', zh: '本地模型' },
        protocol: 'openai',
        baseUrl: `http://127.0.0.1:${CAPSULE_SERVE_PORT}/v1`,
        models: existingAuthModelsFromSetting()
    };
    return provider;
}

let providerDispose: (() => void) | null = null;

/** 供应商的 API Key 固定为本地 capsule 的 Key（ModelAuthRegistry 默认写 OAuth 占位值） */
function ensureCapsuleProviderApiKey(): void {
    const setting = Setting.getInstance();
    const current = setting.getData().providers.find((provider) => provider.name === MODELCAPSULE_PROVIDER_ID);
    if (current?.api_key === CAPSULE_API_KEY) return;
    setting.updateAndSave((draft) => {
        const provider = draft.providers.find((candidate) => candidate.name === MODELCAPSULE_PROVIDER_ID);
        if (provider) provider.api_key = CAPSULE_API_KEY;
    });
}

/**
 * 注册本地模型供应商（幂等）：仅建立 provider 与设置同步入口，模型由同步流程填入。
 * 实验性功能关闭时拒绝注册并返回 false：关闭开关时仍在途的模型同步流程不会把供应商复活。
 */
export function registerModelCapsuleProvider(): boolean {
    if (!isModelCapsuleExperimentalEnabled()) return false;
    if (!modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID)) {
        providerDispose = modelAuthRegistry.registerApplication(MODELCAPSULE_PROVIDER_ID, createLocalModelProvider());
    }
    ensureCapsuleProviderApiKey();
    return true;
}

export function unregisterModelCapsuleProvider(): void {
    if (!providerDispose) return;
    const dispose = providerDispose;
    providerDispose = null;
    dispose();
}

/**
 * 关闭总开关后清掉设置里的本地供应商、模型与指向它们的默认模型选择，
 * 避免模型选择器继续列出已经不可用的本地模型。
 */
export function clearModelCapsuleProviderSettings(): void {
    removeProviderFromSetting(MODELCAPSULE_PROVIDER_ID);
}

/** 按已安装模型列表更新模型设置（安装/卸载/首次启动后调用） */
export function syncModelCapsuleProvider(installed: readonly CapsuleInstalledModel[]): void {
    if (!modelAuthRegistry.get(MODELCAPSULE_PROVIDER_ID) && !registerModelCapsuleProvider()) return;
    modelAuthRegistry.updateModels(MODELCAPSULE_PROVIDER_ID, installedModelsToPluginAuthModels(installed));
    ensureCapsuleProviderApiKey();
}
