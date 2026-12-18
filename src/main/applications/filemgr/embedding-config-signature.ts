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

function normalizedCustomHeaders(value: unknown): Array<[string, string]> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    return Object.entries(value as Record<string, unknown>)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

/**
 * 影响 filemgr 索引模式的嵌入配置指纹（默认嵌入模型、模型与供应商连接信息）。
 * 主进程用它判断是否需要通知 filemgr worker，渲染层用同一指纹兜底刷新状态快照。
 */
export function embeddingConfigSignature(settings: unknown): string {
    const data = (settings ?? {}) as Record<string, any>;
    const alias = data.default_embedding_model || '';
    const models = Array.isArray(data.models) ? data.models : [];
    const builtinModels = Array.isArray(data.builtin_models) ? data.builtin_models : [];
    const providers = Array.isArray(data.providers) ? data.providers : [];
    const model = [...models, ...builtinModels].find((item: any) => item?.alias === alias);
    const provider = providers.find((item: any) => item?.name === model?.provider_name);
    return JSON.stringify({
        alias,
        model_type: model?.model_type || 'chat',
        model_name: model?.model_name || '',
        provider_name: model?.provider_name || '',
        custom_headers: normalizedCustomHeaders(model?.custom_headers),
        timeout: model?.timeout ?? '',
        provider_type: provider?.provider_type || 'openai',
        base_url: provider?.base_url || '',
        api_key: provider?.api_key || '',
        no_proxy: !!provider?.no_proxy,
        no_ssl: !!provider?.no_ssl
    });
}
