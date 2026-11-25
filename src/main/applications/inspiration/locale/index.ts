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

import { zhCn } from './zh-cn.js';
import { enUs } from './en-us.js';

/**
 * 灵感应用词表。本文件会被 renderer 页面静态引用，只能保持纯数据/纯函数，
 * 不得引入 src/locale/index.ts 之类带主进程依赖（Setting → node:worker_threads）
 * 的模块——统一查找链的 t() 放在主进程专用的 locale/main.ts。
 */
export const inspirationTranslations: Record<string, Record<string, string>> = {
    'zh-CN': zhCn,
    'en-US': enUs
};

export function translateInspiration(locale: string, key: string, params?: Record<string, string | number>): string {
    let text = inspirationTranslations[locale]?.[key] ?? zhCn[key] ?? key;
    if (params) {
        for (const [name, value] of Object.entries(params)) {
            text = text.replace(new RegExp(`\\$\\{${name}\\}`, 'g'), String(value));
        }
    }
    return text;
}
