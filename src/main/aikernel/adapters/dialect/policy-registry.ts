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

import { REASONING_EFFORT_LEVELS, type ReasoningEffort } from '../../../../common/reasoning-effort.js';
import {
    isNativeOpenAIEndpoint,
    lookupKnownReasoningEfforts,
    lookupOpenAIFamilyEfforts
} from '../../../utils/model-context.js';
import { googleDialectPolicy } from './google-policy.js';
import type { DialectModelInfo, OpenAIDialectPolicy } from './policy.js';

/**
 * 内置方言声明注册表。顺序即匹配优先级：先命中的方言获胜。
 *
 * 本文件刻意只依赖 policy 与 model-context，不引入 messages：
 * 档位解析是 UI 与 ACP 侧的高频读取路径，若拖入消息/渲染依赖图
 * 会与 utils/setting 形成循环。消息改写侧见 registry.ts。
 */
export const defaultDialectPolicy = {
    id: 'default',
    match: () => true,
    reasoningParams(model: DialectModelInfo, effort: ReasoningEffort | undefined): Record<string, unknown> {
        const levels = resolveCatalogReasoningEfforts(model.model_name) ?? REASONING_EFFORT_LEVELS;
        if (!effort || !levels.includes(effort)) return {};
        if (isNativeOpenAIEndpoint(model.base_url)) return { reasoning_effort: effort };
        if (effort === 'none') return { thinking: { type: 'disabled' } };
        return { thinking: { type: 'enabled' }, reasoning_effort: effort };
    }
} satisfies OpenAIDialectPolicy<'default'>;

const builtinPolicies = [googleDialectPolicy, defaultDialectPolicy] as const;
type BuiltinPolicy = (typeof builtinPolicies)[number];
export type OpenAIDialectId = BuiltinPolicy['id'];

/**
 * 解析模型所属的 OpenAI 兼容方言声明。
 * default 方言的 match 恒为真且排在最后，因此本函数总能返回一个方言。
 */
export function resolveOpenAIDialectPolicy(model: DialectModelInfo): BuiltinPolicy {
    return builtinPolicies.find((policy) => policy.match(model)) ?? defaultDialectPolicy;
}

function resolveCatalogReasoningEfforts(modelName: string) {
    return lookupOpenAIFamilyEfforts(modelName) ?? lookupKnownReasoningEfforts(modelName);
}

/**
 * 解析模型支持的推理档位值列表（始终以 '' 默认项开头）。
 *
 * 这是 OpenDesk 判断「某模型支持哪些档位」的唯一入口：返回的是 OpenDesk 自己的档位体系
 * （''/none/low/medium/high/max），与具体协议、网关能力无关。协议侧如何把这些档位翻译成
 * 服务端参数，由各 adapter 自己的映射负责（见 BaseChatAdapter.resolveReasoningEffort）。
 *
 * 匹配顺序：
 *   1. OpenAI 兼容方言声明的档位（目前为 Google AI Studio）；
 *   2. OpenAI 内置型号精确匹配的档位；
 *   3. model-context 内置表中该模型配置的 reasoningEfforts（系统档位的子集）；
 *   4. 未匹配到时沿用系统全部档位。
 * 返回的列表可直接用于 TUI/GUI 的推理档位选择器。
 */
export function resolveModelReasoningEfforts(model: DialectModelInfo): ReasoningEffort[] {
    // default 方言不声明档位，`?.()` 会落到内置表的精确/模糊匹配。
    const policy: OpenAIDialectPolicy = resolveOpenAIDialectPolicy(model);
    const levels = policy.reasoningEfforts?.(model) ?? resolveCatalogReasoningEfforts(model.model_name);
    const result: ReasoningEffort[] = [''];
    for (const level of REASONING_EFFORT_LEVELS) {
        if (!levels || levels.includes(level)) {
            result.push(level);
        }
    }
    return result;
}
