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
 * TUI 交互面板（askUser / 权限确认 / 计划审批）的用户交互超时。
 *
 * 时限从请求入队那一刻起算，与桌面端面板同一口径：排队等待与远端重发都不会延长等待时长。
 * 定时器 unref，避免一条挂起的交互把 TUI 进程钉住无法退出。
 */
export function startInteractionTimeout(timeoutMs: number, onTimeout: () => void): ReturnType<typeof setTimeout> {
    const timer = setTimeout(onTimeout, timeoutMs);
    (timer as { unref?: () => void } | null)?.unref?.();
    return timer;
}
