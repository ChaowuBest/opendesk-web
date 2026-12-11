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
 * 日志里的 URL 脱敏：token 只应出现在请求头/内存里，不能原样写进日志。
 * 目前会命中的是 AgentGate dashboard / AgentMoss console 的 `?token=` 引导参数。
 */
const SENSITIVE_QUERY_RE = /([?&](?:token|access_token)=)[^&\s#]+/gi;

export function redactUrlSecrets(raw: string): string {
    return raw.replace(SENSITIVE_QUERY_RE, '$1***');
}
