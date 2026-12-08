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

export { googleDialectPolicy, isGoogleOpenAIEndpoint } from './google-policy.js';
export { googleDialect } from './google.js';
export { OpenAIRequestBuilder } from './request-builder.js';
export { resolveModelReasoningEfforts, resolveOpenAIDialectPolicy } from './policy-registry.js';
export { resolveOpenAIDialect } from './registry.js';
export type { DialectModelInfo, DialectReasoningRequest, OpenAIDialectPolicy } from './policy.js';
export type { DialectModel, OpenAIDialect, OpenAIDialectDecoder, OpenAIRequestReplay } from './types.js';
