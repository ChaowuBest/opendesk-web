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
 * 推理档位查询的对外入口。
 *
 * 「某模型支持哪些档位」需要叠加方言声明（如 Gemini 的家族档位表），
 * 而方言层不能反向依赖 utils，因此这个查询归 adapters 层持有。
 * 应用层与 TUI 从这里读取，不必感知 adapters/dialect 的内部结构；
 * 方言实现调整时只需改本文件的转出目标。
 */
export { resolveModelReasoningEfforts } from './dialect/policy-registry.js';
