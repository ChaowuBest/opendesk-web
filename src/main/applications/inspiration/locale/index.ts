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

import { applyLocaleParams, resolveLocaleText } from '../../../../common/locale/pack.js';
import { getLocalePackSnapshot } from '../../../../renderer/locale.js';
import { zhCn } from './zh-cn.js';
import { enUs } from './en-us.js';

/**
 * 灵感应用词表。本文件会被 renderer 页面静态引用，只能保持纯数据/纯函数，
 * 不得引入 src/locale/index.ts 之类带主进程依赖（Setting → node:worker_threads）
 * 的模块——统一查找链的 t() 放在主进程专用的 locale/main.ts。
 *
 * 内置词表只覆盖 zh-CN / en-US；其余系统设置语言（ja-JP / ko-KR / fr-FR 等）的
 * 文案由语言包按 `inspiration.<key>` 增量提供，未覆盖的语言经 resolveLocaleText
 * 回退到 en-US，与全局 t() 的查找链保持同一口径。
 */
export const inspirationTranslations: Record<string, Record<string, string>> = {
    'zh-CN': zhCn,
    'en-US': enUs
};

/** 与主进程 t() 相同的应用域前缀：语言包按 `inspiration.<key>` 覆盖灵感应用词条 */
const INSPIRATION_DOMAIN_PREFIX = 'inspiration';

export function translateInspiration(locale: string, key: string, params?: Record<string, string | number>): string {
    // 语言包增量来自 preload 缓存的快照；非 Electron 环境（主进程/单测）为 null，
    // 此时退化为仅内置词典（zh-CN / en-US），与既有行为一致
    const snapshot = getLocalePackSnapshot();
    const text = resolveLocaleText(
        key,
        locale,
        inspirationTranslations,
        (tag) => snapshot?.incrementsByTag[tag],
        (tag) => snapshot?.fallbackByTag[tag],
        INSPIRATION_DOMAIN_PREFIX
    );
    return applyLocaleParams(text, params);
}
