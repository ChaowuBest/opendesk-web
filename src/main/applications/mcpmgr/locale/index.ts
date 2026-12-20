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

import { translateWithDomain } from '../../../../locale/index.js';
import type { McpServerState } from '../common.js';
import { zhCn } from './zh-cn.js';
import { enUs } from './en-us.js';

const translations: Record<string, Record<string, string>> = {
    'zh-CN': zhCn,
    'en-US': enUs
};

export function t(key: string, params?: Record<string, string | number>): string {
    return translateWithDomain(key, translations, params, undefined, 'mcpmgr');
}

/** 只翻译宿主产生的超时，保留服务器原始错误和 stderr 诊断。 */
export function localizeServerState(state: McpServerState): McpServerState {
    if (!state.connectionTimeout) return state;
    const { connectionTimeout, ...server } = state;
    const { operation, seconds, stderr } = connectionTimeout;
    const message = t('error.operationTimedOut', { operation, seconds });
    if (message.trim()) server.error = stderr ? `${message}\n[stderr] ${stderr}` : message;
    return server;
}
