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
 * 用户交互超时的取值约定：askUser / 安全授权 / 计划审批等交互面板等待用户响应的时长。
 *
 * 放在 common 层，供设置 schema、桌面端与 TUI 面板、GUI/TUI 设置界面共用同一口径，
 * 避免 renderer 为主进程 setting.ts 的 fs / worker_threads 依赖付出打包代价。
 */
export const DEFAULT_INTERACTION_TIMEOUT_SEC = 300;
export const MIN_INTERACTION_TIMEOUT_SEC = 1;
export const MAX_INTERACTION_TIMEOUT_SEC = 86400;

/** 把用户输入解析为合法的交互超时（秒）；非法值返回 null，由调用方报错或回退默认值。 */
export function parseInteractionTimeoutSec(value: unknown): number | null {
    const seconds = typeof value === 'number' ? value : Number(String(value ?? '').trim());
    if (!Number.isInteger(seconds)) return null;
    if (seconds < MIN_INTERACTION_TIMEOUT_SEC || seconds > MAX_INTERACTION_TIMEOUT_SEC) return null;
    return seconds;
}
