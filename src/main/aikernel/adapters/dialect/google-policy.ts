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

import type { ReasoningEffort, ReasoningEffortLevel } from '../../../../common/reasoning-effort.js';
import type { DialectModelInfo, DialectReasoningRequest, OpenAIDialectPolicy } from './policy.js';

const GOOGLE_STANDARD_EFFORTS = ['low', 'medium', 'high'] as const;

/** Gemini 2.5 固定版本用 token 预算表达档位，其余家族用 thinking_level。 */
const GOOGLE_25_THINKING_BUDGET = { low: 1024, medium: 8192, high: 24576 };

/** Direct Google AI Studio OpenAI compatibility only. Vertex AI and third-party gateways use their own contracts. */
export function isGoogleOpenAIEndpoint(provider?: { base_url?: string; provider_type?: string }): boolean {
    if (!provider?.base_url || provider.provider_type === 'anthropic') {
        return false;
    }
    try {
        const endpoint = new URL(provider.base_url);
        return (
            endpoint.protocol === 'https:' &&
            endpoint.hostname === 'generativelanguage.googleapis.com' &&
            /^\/v1beta\/openai\/?$/.test(endpoint.pathname)
        );
    } catch {
        return false;
    }
}

/** 去掉 `models/` 前缀并归一化为小写，用于方言内的家族匹配。 */
export function normalizedGoogleModelName(model: { model_name: string }): string {
    return model.model_name
        .trim()
        .toLowerCase()
        .replace(/^models\//, '');
}

function googleReasoningEfforts(name: string): readonly ReasoningEffortLevel[] {
    // Rolling aliases expose only the levels shared by their targets.
    if (name === 'gemini-pro-latest') return ['low', 'high'];
    if (name === 'gemini-flash-latest' || name === 'gemini-flash-lite-latest') return GOOGLE_STANDARD_EFFORTS;

    // Strip release suffixes only. Keep modality and variant names (e.g. image, native-audio, lite).
    const family = name.replace(/-\d{3}$/, '').replace(/-preview(?:-\d{2}-(?:\d{2}|\d{4}))?$/, '');
    if (family === 'gemini-2.5-flash-lite') return ['none', ...GOOGLE_STANDARD_EFFORTS];
    if (family === 'gemini-2.5-flash' || family === 'gemini-2.5-pro') return GOOGLE_STANDARD_EFFORTS;
    if (family === 'gemini-3-pro') return ['low', 'high'];
    if (/^gemini-4-(hydrogen|neon)$/.test(family)) return [...GOOGLE_STANDARD_EFFORTS, 'max'];
    if (
        /^gemini-3(?:\.[568])?-flash$/.test(family) ||
        /^gemini-3\.(1|5)-flash-lite$/.test(family) ||
        family === 'gemini-3.1-pro' ||
        /^gemini-4-(argon|carbon)$/.test(family)
    ) {
        return GOOGLE_STANDARD_EFFORTS;
    }
    return [];
}

/**
 * 固定版本的 Gemini 2.5 模型才用 thinking_budget。
 * 裸 2.5 别名会被 Google 重定向到更新的模型，此时不能下发 token 预算。
 */
function usesThinkingBudget(name: string): boolean {
    const family = name.replace(/-\d{3}$/, '').replace(/-preview(?:-\d{2}-(?:\d{2}|\d{4}))?$/, '');
    if (family === 'gemini-2.5-flash-lite') return true;
    return (family === 'gemini-2.5-flash' || family === 'gemini-2.5-pro') && family !== name;
}

/**
 * AI Studio 的 `extra_body.google.thinking_config`：
 * - 不请求思维链时退回 `reasoning_effort`（与 custom thinking_config 互斥）；
 * - 请求思维链时用 thinking_level，固定版本 2.5 用 thinking_budget。
 */
export function googleReasoningParams(
    model: { model_name: string },
    effort: ReasoningEffort | undefined,
    includeThoughts: boolean
): Record<string, unknown> {
    const name = normalizedGoogleModelName(model);
    const efforts = googleReasoningEfforts(name);
    // '' 表示「模型默认」，不构成档位声明，按未指定处理。
    const declared: ReasoningEffortLevel | undefined = effort === undefined || effort === '' ? undefined : effort;
    const supported = declared && efforts.includes(declared) ? declared : undefined;
    const level = supported === 'max' ? 'xhigh' : supported;
    // 关闭推理（用户请求 none）或模型不声明档位时走普通字段，此时不需要 thinking_config。
    if (!includeThoughts || efforts.length === 0 || declared === 'none') {
        return level ? { reasoning_effort: level } : {};
    }

    // Google rejects reasoning_effort alongside a custom thinking_config.
    const thinkingConfig: { include_thoughts: boolean; thinking_level?: string; thinking_budget?: number } = {
        include_thoughts: true
    };
    if (level && level !== 'none') {
        if (usesThinkingBudget(name) && level !== 'xhigh') {
            thinkingConfig.thinking_budget = GOOGLE_25_THINKING_BUDGET[level];
        } else {
            thinkingConfig.thinking_level = level;
        }
    }
    return { extra_body: { google: { thinking_config: thinkingConfig } } };
}

/** Google AI Studio 的 OpenAI 兼容方言声明。 */
export const googleDialectPolicy = {
    id: 'google',
    match: (model) => isGoogleOpenAIEndpoint(model),
    reasoningEfforts: (model: DialectModelInfo) => googleReasoningEfforts(normalizedGoogleModelName(model)),
    reasoningParams: (model: DialectModelInfo, effort: ReasoningEffort | undefined, request: DialectReasoningRequest) =>
        googleReasoningParams(model, effort, request.includeThoughts)
} satisfies OpenAIDialectPolicy<'google'>;
