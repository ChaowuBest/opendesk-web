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

/** 方言判定与推理参数解析所需的最小模型信息。 */
export interface DialectModelInfo {
    model_name: string;
    base_url?: string;
    provider_type?: string;
    api_key?: string;
}

/** 本次请求是否要求服务端返回思维链内容。 */
export interface DialectReasoningRequest {
    includeThoughts: boolean;
}

/**
 * OpenAI 兼容协议下的「方言」声明：端点判定、档位声明与推理参数构造。
 *
 * 只依赖模型信息与 OpenDesk 档位体系，不触碰消息对象与流解析，
 * 因此可以被 model-context 的档位解析与 BaseChatAdapter 直接复用。
 * 请求与响应实现通过 id 对应，由协议注册表检查每个声明都有完整实现。
 */
export interface OpenAIDialectPolicy<Id extends string = string> {
    /** 方言标识，同时作为 wire dialect 的注册键。 */
    readonly id: Id;
    /** 端点/模型匹配。注册表中按顺序取第一个命中的方言。 */
    match(model: DialectModelInfo): boolean;
    /**
     * 支持的 OpenDesk 档位。
     * 返回 `undefined` 表示该方言不参与档位声明，交给通用查表；
     * 返回 `[]` 表示方言内明确不支持任何推理档位。
     */
    reasoningEfforts?(model: DialectModelInfo): readonly ReasoningEffortLevel[] | undefined;
    /** 推理相关请求参数，返回对象会被直接展开进 request body。 */
    reasoningParams?(
        model: DialectModelInfo,
        effort: ReasoningEffort | undefined,
        request: DialectReasoningRequest
    ): Record<string, unknown>;
}
