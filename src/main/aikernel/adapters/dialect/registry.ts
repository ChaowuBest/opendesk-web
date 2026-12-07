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

import { OpenAIRequestBuilder } from './request-builder.js';
import { defaultDialectPolicy, resolveOpenAIDialectPolicy, type OpenAIDialectId } from './policy-registry.js';
import { googleDialect } from './google.js';
import type { DialectModel, OpenAIDialect } from './types.js';

type DialectRegistry = { [Id in OpenAIDialectId]: OpenAIDialect<Id> };

const dialects: DialectRegistry = {
    google: googleDialect,
    default: {
        policy: defaultDialectPolicy,
        createRequestBuilder: () => new OpenAIRequestBuilder(),
        createDecoder: () => undefined
    }
};

export function resolveOpenAIDialect(model?: DialectModel): OpenAIDialect {
    // Responses 适配器沿用独立的协议，模型档位查询仍可使用 Gemini 的能力表。
    if (!model || model.provider_type === 'openai-response') return dialects.default;
    return dialects[resolveOpenAIDialectPolicy(model).id];
}
