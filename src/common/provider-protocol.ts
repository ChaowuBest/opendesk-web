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

export const PROVIDER_TYPES = ['openai', 'openai-response', 'anthropic'] as const;
export type ProviderType = (typeof PROVIDER_TYPES)[number];

/** 未指定协议的旧配置使用 Chat Completions，不根据提供商名称自动迁移。 */
export function normalizeProviderType(value: unknown): ProviderType {
    return value === 'openai-response' || value === 'anthropic' ? value : 'openai';
}

export function providerTypeLabel(type: ProviderType, t: (key: string) => string): string {
    return t(`config.provider.protocol.${type}`);
}

export function providerTypeOptions(t: (key: string) => string) {
    return PROVIDER_TYPES.map((value) => ({ value, label: providerTypeLabel(value, t) }));
}
