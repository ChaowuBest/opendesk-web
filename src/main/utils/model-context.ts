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

import { fetchModelUrl, type ModelNetworkConfig } from './model-network.js';
import { TelemetryOperation, TelemetryOperationRegistry } from '../telemetry/operation.js';
import {
    REASONING_EFFORT_LEVELS,
    type ReasoningEffort,
    type ReasoningEffortLevel
} from '../../common/reasoning-effort.js';

/**
 * 已知模型的信息记录，合并了上下文窗口大小、最大输出 token、视觉支持和推理档位。
 * 当 API 无法返回模型信息时用作兜底。
 *
 * key 统一为小写，分隔符用 `-`（即 `.` `_` 都被替换为 `-`）。
 * vision 为 undefined 表示未知，false 表示明确不支持。
 */
interface ModelInfo {
    /** 上下文窗口大小（token），0 表示未知 */
    contextSize: number;
    /** 最大输出 token 数，0 表示未知 */
    maxOutputTokens: number;
    /** 是否支持视觉/图像输入，undefined 表示未知，false 表示明确不支持 */
    vision?: boolean;
    /**
     * 支持的推理档位（系统档位的子集），undefined 表示沿用系统全部档位。
     * 注意：''（模型默认）恒可用，不在此列。
     */
    reasoningEfforts?: ReasoningEffortLevel[];
}

/**
 * 已知模型信息查找表。
 * 数据来源：各厂商官方文档 + OpenRouter + models.dev + LiteLLM + Vercel AI Gateway 交叉验证（2026-10）。
 */
const KNOWN_MODELS: Record<string, ModelInfo> = {
    // ═══════════════════════════════════════════════
    // OpenAI / GPT
    // ═══════════════════════════════════════════════
    // GPT-6 / GPT-6.1 / GPT-6.2 系列（2026-09 ~ 2026-12）：1,050,000 上下文 / 128,000 输出，支持图像输入。
    // 注：Azure、ChatGPT 后端报告的 922,000 是「上下文窗口 - 最大输出」后的可用输入量，不是窗口本身。
    // 档位差异（2026-12 实测 /v1/responses 与 /v1/chat/completions）：
    //   - sol / luna / 6.1-terra 支持 `none`（可关闭推理）；
    //   - astra / 6.1-sol / 6.2-* / 各 healthcare 变体不支持 `none`，仅 low/medium/high/xhigh；
    //   - 全系列支持 `xhigh`（对外映射为 OpenDesk 的 max 档），都不接受 `minimal`。
    // 参数与基座完全一致的 `-pro` 变体不单列：lookupModelInfo 的前缀匹配会命中基座条目（取最长 key）。
    // 只有上下文/输出上限确实不同时才需要单列，例如 gpt-5-pro（输出 272,000）与 gpt-5（128,000）。
    'gpt-6-2-astra-healthcare': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high', 'max']
    },
    'gpt-6-2-sol-healthcare': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high', 'max']
    },
    'gpt-6-2-astra': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high', 'max']
    },
    'gpt-6-2-sol': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high', 'max']
    },
    'gpt-6-1-sol-healthcare': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high', 'max']
    },
    'gpt-6-1-sol': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high', 'max']
    },
    'gpt-6-1-terra': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    'gpt-6-astra-healthcare': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high', 'max']
    },
    'gpt-6-astra': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high', 'max']
    },
    'gpt-6-luna': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    'gpt-6-sol': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    // GPT-5.6（2026-08）：chat/completions 起禁止 tools 与 reasoning 并存，档位与 GPT-6 同源
    'gpt-5-6-sol': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    'gpt-5-6-terra': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    'gpt-5-6-luna': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    'gpt-5-6': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    'gpt-5-5': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    'gpt-5-5-instant': {
        contextSize: 400000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    // GPT-5 / o 系列官方 reasoning_effort 仅支持 none/minimal/low/medium/high/xhigh
    'gpt-5-4': {
        contextSize: 1050000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    'gpt-5-4-mini': {
        contextSize: 400000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    'gpt-5-4-nano': {
        contextSize: 400000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    'gpt-5-3': {
        contextSize: 400000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    'gpt-5-3-codex': {
        contextSize: 400000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    // GPT-5 / o 系列（按 2026-12 实测 chat/completions 结果逐档核实）：
    //   gpt-5 / gpt-5-mini : minimal/low/medium/high（无 none、无 xhigh）
    //   gpt-5-nano        : minimal/medium/high（low 也不被接受）
    //   gpt-5.1           : none/low/medium/high
    //   gpt-5.2 及之后     : none/low/medium/high/xhigh（xhigh 对外映射为 max）
    //   o3               : low/medium/high/xhigh（不可关闭推理）
    // minimal 未进入 OpenDesk 档位体系，因此不在此列出。
    'gpt-5-2': {
        contextSize: 400000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'max']
    },
    'gpt-5-1': {
        contextSize: 400000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'gpt-5-mini': {
        contextSize: 400000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high']
    },
    'gpt-5-nano': {
        contextSize: 400000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['medium', 'high']
    },
    'gpt-5': {
        contextSize: 400000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high']
    },
    'gpt-5-pro': {
        contextSize: 400000,
        maxOutputTokens: 272000,
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high']
    },
    'gpt-5-thinking': {
        contextSize: 400000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'gpt-4-1': { contextSize: 1047576, maxOutputTokens: 32768, vision: true },
    'gpt-4-1-mini': { contextSize: 1047576, maxOutputTokens: 32768, vision: true },
    'gpt-4-1-nano': { contextSize: 1047576, maxOutputTokens: 32768, vision: true },
    'gpt-4o': { contextSize: 128000, maxOutputTokens: 16384, vision: true },
    'gpt-4o-mini': { contextSize: 128000, maxOutputTokens: 16384, vision: true },
    'gpt-4-turbo': { contextSize: 128000, maxOutputTokens: 4096, vision: true },
    'gpt-4': { contextSize: 8192, maxOutputTokens: 8192, vision: false },
    'gpt-4-32k': { contextSize: 32768, maxOutputTokens: 4096, vision: false },
    'gpt-3-5-turbo': { contextSize: 16385, maxOutputTokens: 4096, vision: false },
    'gpt-3-5-turbo-16k': { contextSize: 16384, maxOutputTokens: 4096, vision: false },
    o1: {
        contextSize: 200000,
        maxOutputTokens: 100000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'o1-mini': {
        contextSize: 128000,
        maxOutputTokens: 65536,
        vision: false,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'o1-pro': {
        contextSize: 200000,
        maxOutputTokens: 100000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    o3: {
        contextSize: 200000,
        maxOutputTokens: 100000,
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high', 'max']
    },
    'o3-mini': {
        contextSize: 200000,
        maxOutputTokens: 100000,
        vision: false,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'o4-mini': {
        contextSize: 200000,
        maxOutputTokens: 100000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },

    // ═══════════════════════════════════════════════
    // Claude / Anthropic
    // ═══════════════════════════════════════════════
    // 4.x/5.x 同时保留两种命名：`claude-{版本}-{型号}`（既有）与 `claude-{型号}-{版本}`（Anthropic API 实际返回格式）
    // Anthropic 无 max 档位，限制为 none/low/medium/high
    // Claude 5.5 系列（2026-09 ~ 2026-10）：1M 上下文 / 128K 输出，支持图像与 PDF 输入
    'claude-5-5-opus': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-opus-5-5': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-5-5-sonnet': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-sonnet-5-5': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-5-5-haiku': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-haiku-5-5': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-5-1-fable': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-fable-5-1': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-4-8-opus': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-opus-4-8': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-4-7-opus': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-opus-4-7': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    // 4.6 系列 1M 上下文需要 anthropic-beta: max-tokens-sampling-2025-06-15 header
    'claude-4-6-opus': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-opus-4-6': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-4-6-sonnet': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-sonnet-4-6': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-4-5-opus': {
        contextSize: 200000,
        maxOutputTokens: 64000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-opus-4-5': {
        contextSize: 200000,
        maxOutputTokens: 64000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-4-5-sonnet': {
        contextSize: 200000,
        maxOutputTokens: 64000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-sonnet-4-5': {
        contextSize: 200000,
        maxOutputTokens: 64000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-4-5-haiku': {
        contextSize: 200000,
        maxOutputTokens: 64000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-haiku-4-5': {
        contextSize: 200000,
        maxOutputTokens: 64000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-4-opus': {
        contextSize: 200000,
        maxOutputTokens: 64000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-opus-4': {
        contextSize: 200000,
        maxOutputTokens: 64000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-4-sonnet': {
        contextSize: 200000,
        maxOutputTokens: 64000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-sonnet-4': {
        contextSize: 200000,
        maxOutputTokens: 64000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    // Claude 5 系列，opencode.ai 数据：1M 上下文 / 128K 输出，支持图像与 PDF 输入
    'claude-5-opus': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-opus-5': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-5-sonnet': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-sonnet-5': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-5-fable': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-fable-5': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-3-7-sonnet': {
        contextSize: 200000,
        maxOutputTokens: 64000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-3-5-sonnet': {
        contextSize: 200000,
        maxOutputTokens: 8192,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-3-5-haiku': {
        contextSize: 200000,
        maxOutputTokens: 8192,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-3-opus': {
        contextSize: 200000,
        maxOutputTokens: 4096,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-3-sonnet': {
        contextSize: 200000,
        maxOutputTokens: 4096,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    'claude-3-haiku': {
        contextSize: 200000,
        maxOutputTokens: 4096,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },

    // ═══════════════════════════════════════════════
    // Gemini / Google
    // ═══════════════════════════════════════════════
    // Gemini 4 / 3.8 / 3.7 系列（2026-08 ~ 2026-10）：1,048,576 上下文、多模态输入。
    // gemini-4-argon 的输出上限取 Vercel AI Gateway 的 1,000,000（OpenRouter 上报 Google 端点 943,718、
    // LiteLLM 1,048,576；models.dev 的 32,768 明显偏小，未采用）
    'gemini-4-argon': { contextSize: 1048576, maxOutputTokens: 1000000, vision: true },
    'gemini-3-8-flash': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    'gemini-3-7-flash': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    'gemini-3-1-flash-lite': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    // Google API 的滚动别名：分别指向当前最新的 flash / flash-lite / pro 模型
    'gemini-flash-latest': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    'gemini-flash-lite-latest': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    'gemini-pro-latest': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    'gemini-3-1-flash': { contextSize: 1000000, maxOutputTokens: 65536, vision: true },
    'gemini-3-pro': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    'gemini-3-flash': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    // Gemini 3.5 / 3.6 系列，opencode.ai 数据：1M 上下文 / 64K 输出，多模态输入
    'gemini-3-6-flash': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    'gemini-3-5-flash': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    'gemini-3-5-flash-lite': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    'gemini-3-1-pro-preview': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    'gemini-3-flash-preview': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    'gemini-2-5-pro': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    'gemini-2-5-flash': { contextSize: 1048576, maxOutputTokens: 65536, vision: true },
    'gemini-2-0-flash': { contextSize: 1048576, maxOutputTokens: 8192, vision: true },
    'gemini-1-5-pro': { contextSize: 2097152, maxOutputTokens: 8192, vision: true },
    'gemini-1-5-flash': { contextSize: 1048576, maxOutputTokens: 8192, vision: true },

    // ═══════════════════════════════════════════════
    // Gemma / Google
    // ═══════════════════════════════════════════════
    'gemma-4-31b-it': { contextSize: 262144, maxOutputTokens: 32768, vision: true },
    'gemma-4-26b-a4b-it': { contextSize: 262144, maxOutputTokens: 32768, vision: true },
    'gemma-4-12b-it': { contextSize: 262144, maxOutputTokens: 0, vision: true },
    'gemma-4-e4b-it': { contextSize: 131072, maxOutputTokens: 8192, vision: true },
    'gemma-4-e2b-it': { contextSize: 131072, maxOutputTokens: 8192, vision: true },

    // ═══════════════════════════════════════════════
    // DeepSeek
    // ═══════════════════════════════════════════════
    'deepseek-flash': {
        contextSize: 1000000,
        maxOutputTokens: 384000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'high', 'max']
    },
    'deepseek-v4-pro': { contextSize: 1000000, maxOutputTokens: 384000, vision: false },
    'deepseek-v4-flash': { contextSize: 1000000, maxOutputTokens: 384000, vision: false },
    // DeepSeek flash 系列（含 V4.1 flash）不支持 medium 档位，与 deepseek-flash 对齐
    'deepseek-v4-1-flash': {
        contextSize: 1000000,
        maxOutputTokens: 384000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'high', 'max']
    },
    'deepseek-v4': { contextSize: 1000000, maxOutputTokens: 384000, vision: false },
    // DeepSeek Chat / Reasoner 为官方 API 模型名（底层权重 DeepSeek-V3.2），opencode.ai 数据为 1M/384K
    'deepseek-chat': { contextSize: 1000000, maxOutputTokens: 384000, vision: false },
    'deepseek-reasoner': { contextSize: 1000000, maxOutputTokens: 384000, vision: false },
    'deepseek-v3-2': { contextSize: 131072, maxOutputTokens: 0, vision: false },
    'deepseek-v3-1': { contextSize: 131072, maxOutputTokens: 0, vision: false },
    'deepseek-v3': { contextSize: 131072, maxOutputTokens: 0, vision: false },
    'deepseek-r1': { contextSize: 128000, maxOutputTokens: 32768, vision: false },
    'deepseek-r1-distill-qwen-7b': { contextSize: 131072, maxOutputTokens: 0 },
    'deepseek-r1-distill-qwen-32b': { contextSize: 131072, maxOutputTokens: 0 },
    'deepseek-r1-distill-llama-8b': { contextSize: 131072, maxOutputTokens: 0 },
    'deepseek-r1-distill-llama-70b': { contextSize: 131072, maxOutputTokens: 0 },

    // ═══════════════════════════════════════════════
    // Qwen / Alibaba
    // ═══════════════════════════════════════════════
    // Qwen3.8 系列（2026-08 ~ 2026-09 发布）
    // qwen3.8-max 为正式名（100 万上下文 / 131,072 输出，OpenRouter、models.dev、Vercel 一致），
    // qwen3.8-max-0902 / -prime 等日期与变体快照走前缀匹配
    'qwen3-8-max': { contextSize: 1000000, maxOutputTokens: 131072, vision: true },
    // qwen3.8-omni-flash（2026-09-17 发布）：全模态输入（图/音频/视频），四源一致为 1M / 131,072
    'qwen3-8-omni-flash': { contextSize: 1000000, maxOutputTokens: 131072, vision: true },
    // Qwen3.8-Flash 系列（2026-08-26 发布）：开源版 Qwen3.8-Flash-Next 原生 262K 可扩展至 1M，
    // 云服务版 qwen3.8-flash 默认 1M 上下文，多模态（图/视频输入），数据来自百炼官方文档与 HF model card
    'qwen3-8-flash': { contextSize: 1000000, maxOutputTokens: 131072, vision: true },
    'qwen3-8-flash-next': { contextSize: 1000000, maxOutputTokens: 131072, vision: true },
    'qwen3-7-flash': { contextSize: 1000000, maxOutputTokens: 65536, vision: true },
    'qwen3-7-max': { contextSize: 1000000, maxOutputTokens: 65536, vision: false },
    'qwen3-7-plus': { contextSize: 1000000, maxOutputTokens: 64000, vision: true },
    'qwen3-5-9b': { contextSize: 262144, maxOutputTokens: 65536, vision: false },
    'qwen3-coder-30b-a3b-instruct': { contextSize: 262144, maxOutputTokens: 65536, vision: false },
    'qwq-plus': { contextSize: 131072, maxOutputTokens: 8192, vision: false },
    'qwen-omni-turbo': { contextSize: 32768, maxOutputTokens: 2048, vision: true },
    'qwen-turbo': { contextSize: 1000000, maxOutputTokens: 16384, vision: false },
    'qwen3-6-max': { contextSize: 262144, maxOutputTokens: 65536, vision: false },
    'qwen3-6-plus': { contextSize: 1000000, maxOutputTokens: 65536, vision: true },
    'qwen3-6-flash': { contextSize: 1000000, maxOutputTokens: 65536, vision: true },
    'qwen3-6-27b': { contextSize: 262144, maxOutputTokens: 65536, vision: true },
    'qwen3-6-35b': { contextSize: 262144, maxOutputTokens: 65536, vision: true },
    'qwen3-5-max': { contextSize: 1000000, maxOutputTokens: 0, vision: true },
    'qwen3-5-plus': { contextSize: 1000000, maxOutputTokens: 65536, vision: true },
    'qwen3-5-flash': { contextSize: 1000000, maxOutputTokens: 0, vision: true },
    'qwen3-5-397b': { contextSize: 262144, maxOutputTokens: 65536, vision: true },
    'qwen3-5-122b': { contextSize: 262144, maxOutputTokens: 65536, vision: true },
    'qwen3-5-35b': { contextSize: 262144, maxOutputTokens: 65536, vision: true },
    'qwen3-5-27b': { contextSize: 262144, maxOutputTokens: 65536, vision: true },
    'qwen3-max': { contextSize: 262144, maxOutputTokens: 65536, vision: false },
    'qwen3-coder-plus': { contextSize: 1048576, maxOutputTokens: 65536, vision: false },
    'qwen3-coder-flash': { contextSize: 1000000, maxOutputTokens: 65536, vision: false },
    'qwen3-coder-480b': { contextSize: 262144, maxOutputTokens: 65536, vision: false },
    'qwen3-235b': { contextSize: 131072, maxOutputTokens: 16384, vision: false },
    'qwen3-32b': { contextSize: 131072, maxOutputTokens: 16384, vision: false },
    'qwen3-30b': { contextSize: 131072, maxOutputTokens: 0 },
    'qwen3-14b': { contextSize: 131072, maxOutputTokens: 0 },
    'qwen3-8b': { contextSize: 131072, maxOutputTokens: 0 },
    'qwen3-4b': { contextSize: 131072, maxOutputTokens: 0 },
    'qwen3-1-7b': { contextSize: 131072, maxOutputTokens: 0 },
    'qwen3-0-6b': { contextSize: 32768, maxOutputTokens: 0 },
    'qwen3-vl-plus': { contextSize: 262144, maxOutputTokens: 32768, vision: true },
    'qwen3-vl-235b': { contextSize: 131072, maxOutputTokens: 0, vision: true },
    'qwen3-vl-30b': { contextSize: 131072, maxOutputTokens: 0, vision: true },
    'qwen3-omni-flash': { contextSize: 65536, maxOutputTokens: 0, vision: true },
    'qwen3-next-80b': { contextSize: 131072, maxOutputTokens: 32768, vision: false },
    'qwen2-5-72b': { contextSize: 131072, maxOutputTokens: 0 },
    'qwen2-5-32b': { contextSize: 131072, maxOutputTokens: 0 },
    'qwen2-5-14b': { contextSize: 131072, maxOutputTokens: 0 },
    'qwen2-5-7b': { contextSize: 131072, maxOutputTokens: 0 },
    'qwen2-5-coder-32b': { contextSize: 131072, maxOutputTokens: 0 },
    'qwen2-5-coder-7b': { contextSize: 131072, maxOutputTokens: 0 },
    'qwen-vl-max': { contextSize: 131072, maxOutputTokens: 8192, vision: true },
    'qwen-vl-plus': { contextSize: 131072, maxOutputTokens: 8192, vision: true },
    'qwen2-5-vl-7b': { contextSize: 0, maxOutputTokens: 0, vision: true },
    'qwen2-5-vl-72b': { contextSize: 131072, maxOutputTokens: 8192, vision: true },
    'qwq-32b': { contextSize: 131072, maxOutputTokens: 0 },
    'qwen-plus': { contextSize: 1000000, maxOutputTokens: 32768, vision: false },
    'qwen-flash': { contextSize: 1000000, maxOutputTokens: 32768, vision: false },
    'qwen-max': { contextSize: 32768, maxOutputTokens: 8192, vision: false },

    // ═══════════════════════════════════════════════
    // GLM / Zhipu
    // ═══════════════════════════════════════════════
    'glm-5-3-flash': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: true,
        reasoningEfforts: ['low', 'high', 'max']
    },
    'glm-5-3': {
        contextSize: 1000000,
        maxOutputTokens: 128000,
        vision: false,
        reasoningEfforts: ['low', 'high', 'max']
    },
    'glm-5-2': { contextSize: 1000000, maxOutputTokens: 128000, vision: false },
    'glm-5-1': { contextSize: 200000, maxOutputTokens: 128000, vision: false },
    'glm-5': { contextSize: 204800, maxOutputTokens: 128000, vision: false },
    'glm-5-turbo': { contextSize: 200000, maxOutputTokens: 128000, vision: false },
    'glm-5v-turbo': { contextSize: 200000, maxOutputTokens: 128000, vision: true },
    'glm-4-7': { contextSize: 204800, maxOutputTokens: 128000, vision: false },
    'glm-4-7-flashx': { contextSize: 200000, maxOutputTokens: 128000, vision: false },
    'glm-4-6': { contextSize: 204800, maxOutputTokens: 128000, vision: false },
    'glm-4-6v': { contextSize: 128000, maxOutputTokens: 32768, vision: true },
    'glm-4-5': { contextSize: 131072, maxOutputTokens: 98304, vision: false },
    'glm-4-5-air': { contextSize: 131072, maxOutputTokens: 98304, vision: false },
    'glm-4-5-airx': { contextSize: 128000, maxOutputTokens: 0 },
    'glm-4-5-x': { contextSize: 128000, maxOutputTokens: 0 },
    'glm-4-5v': { contextSize: 64000, maxOutputTokens: 16384, vision: true },
    'glm-4': { contextSize: 128000, maxOutputTokens: 0, vision: false },
    'glm-4v': { contextSize: 0, maxOutputTokens: 0, vision: true },
    'glm-4v-plus': { contextSize: 0, maxOutputTokens: 0, vision: true },
    'glm-for-coding': { contextSize: 200000, maxOutputTokens: 0 },

    // ═══════════════════════════════════════════════
    // Grok / xAI
    // ═══════════════════════════════════════════════
    'grok-4-3': { contextSize: 1000000, maxOutputTokens: 30000, vision: true },
    // Grok 4.5，opencode.ai 数据：上下文 500K、输出 500K、支持图像输入
    'grok-4-5': { contextSize: 500000, maxOutputTokens: 500000, vision: true },
    'grok-4-1': { contextSize: 200000, maxOutputTokens: 65536, vision: true },
    'grok-4': { contextSize: 256000, maxOutputTokens: 65536, vision: true },
    'grok-4-fast-reasoning': { contextSize: 2000000, maxOutputTokens: 65536, vision: true },
    'grok-4-fast-non-reasoning': { contextSize: 2000000, maxOutputTokens: 65536, vision: true },
    'grok-4-20': { contextSize: 1000000, maxOutputTokens: 30000, vision: true },
    'grok-code-fast-1': { contextSize: 256000, maxOutputTokens: 65536, vision: true },
    'grok-build-0-1': { contextSize: 256000, maxOutputTokens: 256000, vision: true },
    'grok-3': { contextSize: 131072, maxOutputTokens: 32768 },
    'grok-3-mini': { contextSize: 131072, maxOutputTokens: 32768 },

    // ═══════════════════════════════════════════════
    // MiniMax
    // ═══════════════════════════════════════════════
    // 上下文、输出上限与推理能力以 MiniMax 官方 API 为准：https://platform.minimax.io/docs/guides/text-generation
    'minimax-m4': {
        contextSize: 1000000,
        maxOutputTokens: 262144,
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high', 'max']
    },
    'minimax-m3-1-flash': {
        contextSize: 1000000,
        maxOutputTokens: 524288,
        vision: true,
        reasoningEfforts: ['low', 'medium', 'high', 'max']
    },
    'minimax-m3': { contextSize: 1000000, maxOutputTokens: 524288, vision: true, reasoningEfforts: [] },
    'minimax-m2-7': { contextSize: 204800, maxOutputTokens: 131072, vision: false },
    'minimax-m2-5': { contextSize: 204800, maxOutputTokens: 131072, vision: false },
    'minimax-m2-5-highspeed': { contextSize: 204800, maxOutputTokens: 131072, vision: false },
    'minimax-m2-1': { contextSize: 204800, maxOutputTokens: 131072, vision: false },
    'minimax-m2': { contextSize: 196608, maxOutputTokens: 128000, vision: false },
    'minimax-m1': { contextSize: 1000000, maxOutputTokens: 0 },
    'minimax-01': { contextSize: 4194304, maxOutputTokens: 0 },

    // ═══════════════════════════════════════════════
    // MiMo / Xiaomi
    // ═══════════════════════════════════════════════
    // MiMo V2.6（2026-09-22 发布）：1,048,576 上下文 / 131,072 输出，支持图/音频/视频输入。
    // -ultraspeed 变体参数与基座一致，不单列；v2.5-pro-ultraspeed 同理命中 mimo-v2-5-pro。
    'mimo-v2-6': { contextSize: 1048576, maxOutputTokens: 131072, vision: true },
    'mimo-v2-6-pro': { contextSize: 1048576, maxOutputTokens: 131072, vision: true },
    'mimo-v2-5': { contextSize: 1048576, maxOutputTokens: 131072, vision: true },
    'mimo-v2-5-pro': { contextSize: 1048576, maxOutputTokens: 131072, vision: false },

    // ═══════════════════════════════════════════════
    // Kimi / Moonshot
    // ═══════════════════════════════════════════════
    // K3.1-Pro（2026-10-23 发布）：1,048,576 上下文 / 104 万输出，支持图像与视频输入。
    // 推理档位 low/high/max 来自 models.dev；-highspeed 变体参数一致，走前缀匹配。
    'kimi-k3-1-pro': {
        contextSize: 1048576,
        maxOutputTokens: 1048576,
        vision: true,
        reasoningEfforts: ['low', 'high', 'max']
    },
    // K3：输出上限取 LiteLLM（Moonshot 官方/Bedrock/Fireworks）与 Vercel 一致的 131,072；
    // OpenRouter 的 943,718 与 models.dev 的 1,048,576 未采用
    'kimi-k3': {
        contextSize: 1048576,
        maxOutputTokens: 131072,
        vision: true,
        reasoningEfforts: ['low', 'high', 'max']
    },
    // K2.7-Code：262,144 / 262,144，-highspeed 变体参数一致，走前缀匹配
    'kimi-k2-7-code': { contextSize: 262144, maxOutputTokens: 262144, vision: true },
    'kimi-k2-6': { contextSize: 262144, maxOutputTokens: 262144, vision: true },
    'kimi-k2-5': { contextSize: 262144, maxOutputTokens: 262144, vision: true },
    'kimi-k2': { contextSize: 262144, maxOutputTokens: 0 },
    'kimi-k2-turbo': { contextSize: 262144, maxOutputTokens: 0 },
    'kimi-k2-thinking': { contextSize: 262144, maxOutputTokens: 262144, vision: false },
    'moonshot-v1-8k': { contextSize: 8192, maxOutputTokens: 0 },
    'moonshot-v1-32k': { contextSize: 32768, maxOutputTokens: 0 },
    'moonshot-v1-128k': { contextSize: 131072, maxOutputTokens: 0 },

    // ═══════════════════════════════════════════════
    // Hy / Tencent-Hunyuan
    // ═══════════════════════════════════════════════
    hy3: { contextSize: 262144, maxOutputTokens: 0, vision: false },
    'hy3-fp8': { contextSize: 262144, maxOutputTokens: 0, vision: false },
    'hy3-preview': { contextSize: 256000, maxOutputTokens: 64000, vision: false },

    // ═══════════════════════════════════════════════
    // Doubao / ByteDance
    // ═══════════════════════════════════════════════
    'doubao-seed-2-1-pro': { contextSize: 256000, maxOutputTokens: 0, vision: true },
    'doubao-seed-2-1-turbo': { contextSize: 256000, maxOutputTokens: 0, vision: true },
    'doubao-seed-2-0-pro': { contextSize: 256000, maxOutputTokens: 0, vision: true },
    'doubao-seed-2-0-lite': { contextSize: 256000, maxOutputTokens: 0, vision: true },
    'doubao-seed-2-0-mini': { contextSize: 256000, maxOutputTokens: 0, vision: true },
    'doubao-seed-2-0-code': { contextSize: 256000, maxOutputTokens: 0, vision: true },
    'doubao-seed-1-8': { contextSize: 256000, maxOutputTokens: 0, vision: true },
    'doubao-seed-1-6': { contextSize: 256000, maxOutputTokens: 0, vision: true },
    'doubao-seed-1-6-flash': { contextSize: 256000, maxOutputTokens: 0, vision: true },
    'doubao-seed-1-6-thinking': { contextSize: 256000, maxOutputTokens: 0, vision: true },
    'doubao-seed-1-6-lite': { contextSize: 256000, maxOutputTokens: 0 },
    'doubao-1-5-pro-32k': { contextSize: 32768, maxOutputTokens: 0, vision: true },
    'doubao-1-5-lite-32k': { contextSize: 32768, maxOutputTokens: 0 },
    'doubao-1-5-pro-256k': { contextSize: 262144, maxOutputTokens: 0, vision: true },
    'doubao-1-5-thinking-pro': { contextSize: 131072, maxOutputTokens: 0 },
    'doubao-pro-32k': { contextSize: 32768, maxOutputTokens: 0 },
    'doubao-lite-32k': { contextSize: 32768, maxOutputTokens: 0 },
    'doubao-pro-128k': { contextSize: 131072, maxOutputTokens: 0 },
    'doubao-pro-256k': { contextSize: 262144, maxOutputTokens: 0 },

    // ═══════════════════════════════════════════════
    // Llama / Meta
    // ═══════════════════════════════════════════════
    'llama-4-scout': { contextSize: 3500000, maxOutputTokens: 16384, vision: true },
    'llama-4-maverick': { contextSize: 1000000, maxOutputTokens: 16384, vision: true },
    'llama-3-3-70b': { contextSize: 128000, maxOutputTokens: 4096, vision: false },
    'llama-3-1-8b': { contextSize: 131072, maxOutputTokens: 0, vision: false },
    'llama-3-1-70b': { contextSize: 131072, maxOutputTokens: 0, vision: false },
    'llama-3-1-405b': { contextSize: 131072, maxOutputTokens: 0, vision: false },

    // ═══════════════════════════════════════════════
    // Mistral
    // ═══════════════════════════════════════════════
    'mistral-large': { contextSize: 262144, maxOutputTokens: 262144, vision: true },
    'mistral-small': { contextSize: 256000, maxOutputTokens: 256000, vision: true },
    'mistral-medium': { contextSize: 262144, maxOutputTokens: 262144, vision: true },
    'mistral-7b': { contextSize: 32768, maxOutputTokens: 0, vision: false },
    'mixtral-8x7b': { contextSize: 32768, maxOutputTokens: 0, vision: false },
    'mixtral-8x22b': { contextSize: 65536, maxOutputTokens: 0, vision: false },
    // Mistral 新增模型（opencode.ai 数据）：Devstral / Pixtral / Magistral / Codestral / Nemo
    'devstral-2512': { contextSize: 262144, maxOutputTokens: 262144, vision: false },
    'devstral-small-2507': { contextSize: 128000, maxOutputTokens: 128000, vision: false },
    'devstral-medium-2507': { contextSize: 128000, maxOutputTokens: 128000, vision: false },
    'magistral-medium': { contextSize: 128000, maxOutputTokens: 16384, vision: false },
    'pixtral-large': { contextSize: 128000, maxOutputTokens: 128000, vision: true },
    'pixtral-12b': { contextSize: 128000, maxOutputTokens: 128000, vision: true },
    'mistral-nemo': { contextSize: 128000, maxOutputTokens: 128000, vision: false },
    codestral: { contextSize: 256000, maxOutputTokens: 4096, vision: false },

    // ═══════════════════════════════════════════════
    // Cohere
    // ═══════════════════════════════════════════════
    'command-a-plus': { contextSize: 128000, maxOutputTokens: 64000, vision: true },
    'command-a': { contextSize: 256000, maxOutputTokens: 8000, vision: false },
    'command-a-reasoning': { contextSize: 256000, maxOutputTokens: 32000, vision: false },
    'command-a-vision': { contextSize: 128000, maxOutputTokens: 8000, vision: true },
    'north-mini-code': { contextSize: 256000, maxOutputTokens: 64000, vision: false },
    'command-r': { contextSize: 128000, maxOutputTokens: 4000, vision: false },
    'command-r-plus': { contextSize: 128000, maxOutputTokens: 4000, vision: false },
    'command-r7b': { contextSize: 128000, maxOutputTokens: 4000, vision: false },

    // ═══════════════════════════════════════════════
    // Ornith / Deepreinforce
    // ═══════════════════════════════════════════════
    'ornith-1-0-9b': { contextSize: 262144, maxOutputTokens: 0, vision: true },
    'ornith-1-0-31b': { contextSize: 262144, maxOutputTokens: 384000, vision: true },
    'ornith-1-0-35b': { contextSize: 262144, maxOutputTokens: 384000, vision: true },
    'ornith-1-0-397b': { contextSize: 262144, maxOutputTokens: 0, vision: true },

    // ═══════════════════════════════════════════════
    // LongCat / Meituan
    // ═══════════════════════════════════════════════
    'longcat-2-0': { contextSize: 1000000, maxOutputTokens: 131072, vision: false },

    // ═══════════════════════════════════════════════
    // Muse Spark / Meta
    // ═══════════════════════════════════════════════
    // Muse 系列（2026-04 ~ 2026-10）：1,048,576 上下文 / 131,072 输出，多模态（图/视频/PDF/音频）输入。
    // 输出上限取 models.dev 与 LiteLLM（meta 官方）一致的 131,072（Vercel 报 1,048,576、OpenRouter 943,718）。
    // -contributor 变体参数与基座一致，不单列，走前缀匹配。
    'muse-wonder-1-0': { contextSize: 1048576, maxOutputTokens: 131072, vision: true },
    'muse-spark-1-3': { contextSize: 1048576, maxOutputTokens: 131072, vision: true },
    'muse-spark-1-2': { contextSize: 1048576, maxOutputTokens: 131072, vision: true },
    'muse-spark-1-1': { contextSize: 1048576, maxOutputTokens: 131072, vision: true },

    // ═══════════════════════════════════════════════
    // MAI / Microsoft
    // ═══════════════════════════════════════════════
    'mai-code-1-flash': { contextSize: 256000, maxOutputTokens: 128000, vision: false },

    // ═══════════════════════════════════════════════
    // Nemotron / NVIDIA
    // ═══════════════════════════════════════════════
    'nemotron-3-ultra-550b': { contextSize: 1000000, maxOutputTokens: 128000, vision: false },
    'nemotron-3-super-120b': { contextSize: 262144, maxOutputTokens: 262144, vision: false },
    'nemotron-3-nano-30b': { contextSize: 262144, maxOutputTokens: 262144, vision: false },
    'nemotron-3-nano-omni-30b': { contextSize: 256000, maxOutputTokens: 65536, vision: true },
    'nemotron-cascade-2-30b': { contextSize: 256000, maxOutputTokens: 32768, vision: false },
    'nemotron-nano-9b': { contextSize: 131072, maxOutputTokens: 131072, vision: false },
    'nemotron-nano-12b-vl': { contextSize: 128000, maxOutputTokens: 128000, vision: true },
    'nemotron-mini-4b': { contextSize: 128000, maxOutputTokens: 8192, vision: false },
    'llama-3-1-nemotron-70b': { contextSize: 128000, maxOutputTokens: 8192, vision: false },
    'llama-3-1-nemotron-ultra-253b': { contextSize: 128000, maxOutputTokens: 8192, vision: false },
    'llama-3-3-nemotron-super-49b': { contextSize: 131072, maxOutputTokens: 131072, vision: false },
    'mistral-nemotron': { contextSize: 128000, maxOutputTokens: 8192, vision: false },

    // ═══════════════════════════════════════════════
    // Sonar / Perplexity
    // ═══════════════════════════════════════════════
    sonar: { contextSize: 128000, maxOutputTokens: 4096, vision: false },
    'sonar-pro': { contextSize: 200000, maxOutputTokens: 8192, vision: true },
    'sonar-reasoning-pro': { contextSize: 128000, maxOutputTokens: 4096, vision: true },

    // ═══════════════════════════════════════════════
    // Laguna / Poolside
    // ═══════════════════════════════════════════════
    'laguna-s-2-1': { contextSize: 1048576, maxOutputTokens: 32768, vision: false },
    'laguna-xs-2-1': { contextSize: 262144, maxOutputTokens: 32768, vision: false },
    'laguna-xs-2': { contextSize: 262144, maxOutputTokens: 32768, vision: false },
    'laguna-m-1': { contextSize: 262144, maxOutputTokens: 32768, vision: false },

    // ═══════════════════════════════════════════════
    // Fugu / Sakana
    // ═══════════════════════════════════════════════
    fugu: { contextSize: 1000000, maxOutputTokens: 128000, vision: true },

    // ═══════════════════════════════════════════════
    // Sarvam
    // ═══════════════════════════════════════════════
    'sarvam-30b': { contextSize: 128000, maxOutputTokens: 128000, vision: false },
    'sarvam-105b': { contextSize: 131072, maxOutputTokens: 131072, vision: false },

    // ═══════════════════════════════════════════════
    // Step / StepFun
    // ═══════════════════════════════════════════════
    'step-3-7-flash': { contextSize: 256000, maxOutputTokens: 256000, vision: true },
    'step-3-5-flash': { contextSize: 256000, maxOutputTokens: 256000, vision: false },

    // ═══════════════════════════════════════════════
    // Inkling / Thinking Machines
    // ═══════════════════════════════════════════════
    inkling: { contextSize: 1048576, maxOutputTokens: 1048576, vision: true },

    // ═══════════════════════════════════════════════
    // GPT-OSS / OpenAI
    // ═══════════════════════════════════════════════
    'gpt-oss-20b': { contextSize: 131072, maxOutputTokens: 32768, vision: false },
    'gpt-oss-120b': { contextSize: 131072, maxOutputTokens: 32768, vision: false },
    'o3-pro': {
        contextSize: 200000,
        maxOutputTokens: 100000,
        vision: true,
        reasoningEfforts: ['none', 'low', 'medium', 'high']
    },

    // ═══════════════════════════════════════════════
    // MiMo V2 / Xiaomi
    // ═══════════════════════════════════════════════
    'mimo-v2-omni': { contextSize: 262144, maxOutputTokens: 131072, vision: true },
    'mimo-v2-pro': { contextSize: 1048576, maxOutputTokens: 131072, vision: false },
    'mimo-v2-flash': { contextSize: 262144, maxOutputTokens: 65536, vision: false }
};

// ═══════════════════════════════════════════════
// 提取函数（兼容多种 API 格式）
// ═══════════════════════════════════════════════

/**
 * 从模型对象中提取是否支持视觉/图像输入的能力。
 * 兼容多种 API 格式：
 * - OpenRouter: architecture.modality 包含 "image" 或 "multimodal"
 * - 通用: capabilities.vision, supports_vision
 */
function extractVisionSupport(model: any): boolean | undefined {
    if (!model) return undefined;

    const modality = model.architecture?.modality ?? model.modality ?? '';
    if (typeof modality === 'string') {
        const lower = modality.toLowerCase();
        if (lower.includes('image') || lower.includes('multimodal') || lower.includes('vision')) {
            return true;
        }
    }

    if (model.capabilities?.vision === true) return true;
    if (model.supports_vision === true) return true;
    if (model.model_info?.supports_vision === true) return true;

    return undefined;
}

function pickPositiveNumber(candidates: unknown[]): number {
    for (const val of candidates) {
        if (typeof val === 'number' && val > 0) return val;
    }
    return 0;
}

/**
 * 从模型对象中提取上下文窗口大小，兼容多种 API 格式：
 * - 火山引擎 Ark: token_limits.context_window
 * - OpenRouter: context_length
 * - vLLM: max_model_len
 * - 通用: context_window, max_context_length
 */
function extractContextSize(model: any): number {
    if (!model) return 0;
    return pickPositiveNumber([
        model.token_limits?.context_window,
        model.token_limits?.max_input_token_length,
        model.context_length,
        model.context_window,
        model.max_context_length,
        model.max_model_len,
        model.model_info?.context_length,
        model.model_info?.context_window
    ]);
}

/**
 * 从模型对象中提取最大输出 token 数，兼容多种 API 格式：
 * - OpenAI 兼容: token_limits.max_output_tokens / max_completion_tokens
 * - 通用: max_output_tokens / max_completion_tokens / output_token_limit
 * - 扩展: model_info.max_output_tokens / top_provider.max_completion_tokens
 */
function extractMaxOutputTokens(model: any): number {
    if (!model) return 0;
    return pickPositiveNumber([
        model.token_limits?.max_output_tokens,
        model.token_limits?.max_completion_tokens,
        model.max_output_tokens,
        model.max_completion_tokens,
        model.output_token_limit,
        model.model_info?.max_output_tokens,
        model.model_info?.max_completion_tokens,
        model.top_provider?.max_completion_tokens
    ]);
}

/**
 * 在模型列表中查找目标模型，支持多种匹配策略：
 * 1. id 精确匹配
 * 2. name 精确匹配
 * 3. id 或 name 前缀匹配（取最新的）
 */
function findModelInList(models: any[], modelName: string): any | undefined {
    const norm = modelName.toLowerCase().replace(/[._]/g, '-');
    const normId = (m: any) => (m.id ?? '').toLowerCase().replace(/[._]/g, '-');
    const normName = (m: any) => (m.name ?? '').toLowerCase().replace(/[._]/g, '-');

    return (
        models.find((m: any) => m.id === modelName) ??
        models.find((m: any) => m.name === modelName) ??
        models.find((m: any) => normId(m) === norm) ??
        models.find((m: any) => normName(m) === norm) ??
        models
            .filter((m: any) => {
                const id = normId(m),
                    name = normName(m);
                return id.startsWith(norm) || name.startsWith(norm) || norm.startsWith(id) || norm.startsWith(name);
            })
            .sort((a: any, b: any) => (b.created ?? 0) - (a.created ?? 0))[0]
    );
}

// ═══════════════════════════════════════════════
// API 查询函数
// ═══════════════════════════════════════════════

/**
 * 去掉 base_url 尾部斜杠。Google AI Studio 模板的地址以 `/openai/` 结尾，
 * 直接拼接会得到 `//models` 这样的非法路径。
 */
function trimTrailingSlashes(baseUrl: string): string {
    return baseUrl.trim().replace(/\/+$/, '');
}

/**
 * 尝试通过 OpenAI 兼容 API 的 /models 端点获取模型的上下文窗口大小。
 * 失败时返回 0 表示未知。
 */
export async function fetchContextSizeFromAPI(
    modelInstance: {
        base_url: string;
        api_key: string;
        model_name: string;
    } & ModelNetworkConfig
): Promise<number> {
    return TelemetryOperationRegistry.aroundOperation(new TelemetryOperation('llm.metadata_query'), async () => {
        const { api_key: apiKey, model_name: modelName } = modelInstance;
        const baseUrl = trimTrailingSlashes(modelInstance.base_url);
        const headers: Record<string, string> = {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
        };

        try {
            const resp = await fetchModelUrl(modelInstance, `${baseUrl}/models/${encodeURIComponent(modelName)}`, {
                headers,
                signal: AbortSignal.timeout(5000)
            });
            if (resp.ok) {
                const size = extractContextSize(await resp.json());
                if (size > 0) return size;
            }
        } catch {
            /* 忽略单模型端点错误 */
        }

        try {
            const resp = await fetchModelUrl(modelInstance, `${baseUrl}/models`, {
                headers,
                signal: AbortSignal.timeout(8000)
            });
            if (resp.ok) {
                const body = await resp.json();
                const models: any[] = body.data ?? body;
                const match = findModelInList(models, modelName);
                if (match) {
                    const size = extractContextSize(match);
                    if (size > 0) return size;
                }
            }
        } catch {
            /* 忽略列表端点错误 */
        }

        return 0;
    });
}

/**
 * 尝试通过 OpenAI 兼容 API 的 /models 端点获取模型的最大输出 token 数。
 * 失败时返回 0 表示未知。
 */
export async function fetchMaxOutputTokensFromAPI(
    modelInstance: {
        base_url: string;
        api_key: string;
        model_name: string;
    } & ModelNetworkConfig
): Promise<number> {
    return TelemetryOperationRegistry.aroundOperation(new TelemetryOperation('llm.metadata_query'), async () => {
        const { api_key: apiKey, model_name: modelName } = modelInstance;
        const baseUrl = trimTrailingSlashes(modelInstance.base_url);
        const headers: Record<string, string> = {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
        };

        try {
            const resp = await fetchModelUrl(modelInstance, `${baseUrl}/models/${encodeURIComponent(modelName)}`, {
                headers,
                signal: AbortSignal.timeout(5000)
            });
            if (resp.ok) {
                const size = extractMaxOutputTokens(await resp.json());
                if (size > 0) return size;
            }
        } catch {
            /* 忽略单模型端点错误 */
        }

        try {
            const resp = await fetchModelUrl(modelInstance, `${baseUrl}/models`, {
                headers,
                signal: AbortSignal.timeout(8000)
            });
            if (resp.ok) {
                const body = await resp.json();
                const models: any[] = body.data ?? body;
                const match = findModelInList(models, modelName);
                if (match) {
                    const size = extractMaxOutputTokens(match);
                    if (size > 0) return size;
                }
            }
        } catch {
            /* 忽略列表端点错误 */
        }

        return 0;
    });
}

/**
 * 尝试通过 OpenAI 兼容 API 的 /models 端点获取模型是否支持视觉输入。
 * 返回 true/false，如果无法判断则返回 undefined。
 */
export async function fetchVisionSupportFromAPI(
    modelInstance: {
        base_url: string;
        api_key: string;
        model_name: string;
    } & ModelNetworkConfig
): Promise<boolean | undefined> {
    return TelemetryOperationRegistry.aroundOperation(new TelemetryOperation('llm.metadata_query'), async () => {
        const { api_key: apiKey, model_name: modelName } = modelInstance;
        const baseUrl = trimTrailingSlashes(modelInstance.base_url);
        const headers: Record<string, string> = {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
        };

        try {
            const resp = await fetchModelUrl(modelInstance, `${baseUrl}/models/${encodeURIComponent(modelName)}`, {
                headers,
                signal: AbortSignal.timeout(5000)
            });
            if (resp.ok) {
                const result = extractVisionSupport(await resp.json());
                if (result !== undefined) return result;
            }
        } catch {
            /* 忽略单模型端点错误 */
        }

        try {
            const resp = await fetchModelUrl(modelInstance, `${baseUrl}/models`, {
                headers,
                signal: AbortSignal.timeout(8000)
            });
            if (resp.ok) {
                const body = await resp.json();
                const models: any[] = body.data ?? body;
                const match = findModelInList(models, modelName);
                if (match) {
                    const result = extractVisionSupport(match);
                    if (result !== undefined) return result;
                }
            }
        } catch {
            /* 忽略列表端点错误 */
        }

        return undefined;
    });
}

// ═══════════════════════════════════════════════
// 名称标准化与匹配辅助
// ═══════════════════════════════════════════════

/**
 * 标准化模型名称：小写 + 分隔符归一化为 `-`
 */
function normalize(name: string): string {
    return name.toLowerCase().replace(/[._]/g, '-');
}

/**
 * 去掉 provider 前缀（`/` 之前的部分）
 * "Pro/moonshotai/Kimi-K2.5" → "Kimi-K2.5"
 * "deepseek-ai/DeepSeek-V3.2" → "DeepSeek-V3.2"
 */
function stripProviderPrefix(name: string): string {
    const idx = name.lastIndexOf('/');
    return idx >= 0 ? name.slice(idx + 1) : name;
}

/**
 * 逐步去掉尾部的日期/版本后缀：
 *   1. 6 位日期  "-241215"
 *   2. ISO 日期  "-2024-08-06"
 *   3. 常见变体  "-instruct", "-chat", "-preview", "-latest", "-terminus", "-thinking" 等
 */
function stripSuffixes(name: string): string[] {
    const variants: string[] = [name];
    const push = (v: string) => {
        if (v !== name && !variants.includes(v)) variants.push(v);
    };

    // 6 位日期后缀
    push(name.replace(/-\d{6}$/, ''));
    // ISO 日期后缀
    push(name.replace(/-\d{4}-\d{2}-\d{2}$/, ''));
    // 常见变体词
    const suffixPattern =
        /-(instruct|chat|preview|latest|terminus|thinking|character|functioncall|browsing|online|turbo|fast|slow|free|hf|fp16|bf16|awq|gptq|gguf)$/;
    for (const v of [...variants]) {
        const stripped = v.replace(suffixPattern, '');
        push(stripped);
    }
    return variants;
}

// ═══════════════════════════════════════════════
// 统一的模型信息查找
// ═══════════════════════════════════════════════

/**
 * 在 KNOWN_MODELS 表中查找模型信息。
 *
 * 匹配策略（按优先级）：
 *   1. 去前缀 + 标准化后精确匹配
 *   2. 再逐步去掉日期/变体后缀匹配
 *   3. 前缀匹配：key 是 base 的前缀 → 输入比 key 更具体，取最长 key（最精确匹配）
 *   4. 反向前缀匹配：base 是 key 的前缀 → 输入太短/模糊，保守取 contextSize 最小的
 *
 * 前缀匹配（step 3）与反向前缀匹配（step 4）使用不同策略：
 * - 前缀匹配中 key 越长约精确，应优先选择；
 * - 反向前缀匹配中多个 key 都可能匹配同一个短输入，保守兜底。
 */
function lookupModelInfo(rawModelName: string): ModelInfo | undefined {
    const base = normalize(stripProviderPrefix(rawModelName));
    if (!base) return undefined;
    const candidates = stripSuffixes(base);

    for (const c of candidates) {
        if (KNOWN_MODELS[c] !== undefined) return KNOWN_MODELS[c];
    }

    // 前缀匹配：key 是 base 的前缀 → 输入比 key 更具体，取最长 key（最精确匹配）
    let bestLen = 0;
    let bestInfo: ModelInfo | undefined = undefined;
    for (const [key, info] of Object.entries(KNOWN_MODELS)) {
        if (base.startsWith(key) && info.contextSize > 0 && key.length > bestLen) {
            bestLen = key.length;
            bestInfo = info;
        }
    }
    if (bestInfo) return bestInfo;

    // 反向前缀匹配：base（或其去后缀版本）是 key 的前缀 → 输入太短/模糊，
    // 多个 key 都可能匹配，保守取 contextSize 最小的，避免高估模型能力。
    for (const c of candidates) {
        let rBestInfo: ModelInfo | undefined = undefined;
        let rBestSize = Infinity;
        for (const [key, info] of Object.entries(KNOWN_MODELS)) {
            if (c && key.startsWith(c) && info.contextSize > 0 && info.contextSize < rBestSize) {
                rBestSize = info.contextSize;
                rBestInfo = info;
            }
        }
        if (rBestInfo) return rBestInfo;
    }

    return undefined;
}

/**
 * 在 KNOWN_MODELS 表中查找模型的上下文窗口大小。
 * 匹配策略与 lookupModelInfo 保持一致。
 */
export function lookupKnownContextSize(rawModelName: string): number {
    return lookupModelInfo(rawModelName)?.contextSize ?? 0;
}

export function isNativeOpenAIEndpoint(baseUrl: string | undefined): boolean {
    return !!baseUrl && URL.canParse(baseUrl) && new URL(baseUrl).origin === 'https://api.openai.com';
}

/**
 * 精确查内置 GPT / o 系列的档位声明（不做上下文预算的模糊前缀匹配，避免把
 * `gpt-4` 之类的别名误判成 `gpt-4o`）。
 *
 * 返回值语义：
 * - `undefined`：不是内置 OpenAI 型号，调用方应沿用「未知 → 全部档位」的保守策略；
 * - `[]`：是内置型号但表中未声明任何档位（如 gpt-4o），即明确不支持推理档位。
 */
function lookupOpenAIFamilyEfforts(modelName: string): ReasoningEffortLevel[] | undefined {
    let key = normalize(stripProviderPrefix(modelName));
    if (!/^(?:gpt-\d|o\d+(?:-|$))/.test(key)) return undefined;
    while (key) {
        if (Object.hasOwn(KNOWN_MODELS, key)) return KNOWN_MODELS[key].reasoningEfforts ?? [];
        const separator = key.lastIndexOf('-');
        if (separator < 0) break;
        key = key.slice(0, separator);
    }
    return undefined;
}

/**
 * 在 KNOWN_MODELS 表中查找模型的最大输出 token 上限。
 * 匹配策略与 lookupModelInfo 保持一致。
 */
export function lookupKnownMaxOutputTokens(rawModelName: string): number {
    return lookupModelInfo(rawModelName)?.maxOutputTokens ?? 0;
}

/**
 * 在 KNOWN_MODELS 表中查找模型是否支持视觉输入。
 * 匹配策略与 lookupModelInfo 保持一致。
 */
export function lookupKnownVisionSupport(rawModelName: string): boolean | undefined {
    return lookupModelInfo(rawModelName)?.vision;
}

/**
 * 解析模型的视觉支持配置。
 *
 * 优先使用用户手动配置的 `vision`（true/false）；当其为 undefined 时，
 * 回退到内置表自动识别（即 lookupKnownVisionSupport）。
 * 返回 undefined 表示既没有手动配置，内置表也无法确定。
 */
export function resolveModelVisionSupport(model: { model_name: string; vision?: boolean }): boolean | undefined {
    if (typeof model.vision === 'boolean') {
        return model.vision;
    }
    return lookupKnownVisionSupport(model.model_name);
}

/**
 * 在 KNOWN_MODELS 表中查找模型支持的推理档位（不含 '' 默认项）。
 * 匹配策略与 lookupModelInfo 保持一致；查不到时返回 undefined。
 */
export function lookupKnownReasoningEfforts(rawModelName: string): ReasoningEffortLevel[] | undefined {
    return lookupModelInfo(rawModelName)?.reasoningEfforts;
}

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

type ReasoningModel = { model_name: string; base_url?: string; provider_type?: string };

interface GoogleReasoningPolicy {
    efforts: readonly ReasoningEffortLevel[];
    usesThinkingBudget?: boolean;
}

const GOOGLE_STANDARD_EFFORTS = ['low', 'medium', 'high'] as const;

/** Undefined delegates to the provider's usual policy. Unknown direct models use Google's default effort. */
export function resolveGoogleOpenAIReasoning(model: ReasoningModel): GoogleReasoningPolicy | undefined {
    if (!isGoogleOpenAIEndpoint(model)) return undefined;
    const name = model.model_name
        .trim()
        .toLowerCase()
        .replace(/^models\//, '');
    // Rolling aliases expose only the levels shared by their targets.
    if (name === 'gemini-pro-latest') return { efforts: ['low', 'high'] };
    if (name === 'gemini-flash-latest' || name === 'gemini-flash-lite-latest')
        return { efforts: GOOGLE_STANDARD_EFFORTS };

    // Strip release suffixes only. Keep modality and variant names (e.g. image, native-audio, lite).
    const family = name.replace(/-\d{3}$/, '').replace(/-preview(?:-\d{2}-(?:\d{2}|\d{4}))?$/, '');
    if (family === 'gemini-2.5-flash-lite')
        return { efforts: ['none', ...GOOGLE_STANDARD_EFFORTS], usesThinkingBudget: true };
    if (family === 'gemini-2.5-flash' || family === 'gemini-2.5-pro') {
        // Google redirects the bare 2.5 aliases to newer models. Pinned 2.5 releases use token budgets.
        return { efforts: GOOGLE_STANDARD_EFFORTS, usesThinkingBudget: family !== name };
    }
    if (family === 'gemini-3-pro') return { efforts: ['low', 'high'] };
    if (/^gemini-4-(hydrogen|neon)$/.test(family)) return { efforts: [...GOOGLE_STANDARD_EFFORTS, 'max'] };
    if (
        /^gemini-3(?:\.[568])?-flash$/.test(family) ||
        /^gemini-3\.(1|5)-flash-lite$/.test(family) ||
        family === 'gemini-3.1-pro' ||
        /^gemini-4-(argon|carbon)$/.test(family)
    ) {
        return { efforts: GOOGLE_STANDARD_EFFORTS };
    }
    return { efforts: [] };
}

/**
 * 解析模型支持的推理档位值列表（始终以 '' 默认项开头）。
 *
 * 这是 OpenDesk 判断「某模型支持哪些档位」的唯一入口：返回的是 OpenDesk 自己的档位体系
 * （''/none/low/medium/high/max），与具体协议、网关能力无关。协议侧如何把这些档位翻译成
 * 服务端参数，由各 adapter 自己的映射负责（见 BaseChatAdapter.resolveReasoningEffort）。
 *
 * 匹配顺序：
 *   1. Google 官方 OpenAI 兼容接口的模型档位；
 *   2. OpenAI 内置型号精确匹配的档位；
 *   3. model-context 内置表中该模型配置的 reasoningEfforts（系统档位的子集）；
 *   4. 未匹配到时沿用系统全部档位。
 * 返回的列表可直接用于 TUI/GUI 的推理档位选择器。
 */
export function resolveModelReasoningEfforts(model: ReasoningModel): ReasoningEffort[] {
    const levels =
        resolveGoogleOpenAIReasoning(model)?.efforts ??
        lookupOpenAIFamilyEfforts(model.model_name) ??
        lookupKnownReasoningEfforts(model.model_name);
    const result: ReasoningEffort[] = [''];
    for (const level of REASONING_EFFORT_LEVELS) {
        if (!levels || levels.includes(level)) {
            result.push(level);
        }
    }
    return result;
}
