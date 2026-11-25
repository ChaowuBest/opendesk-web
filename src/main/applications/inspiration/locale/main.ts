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
 * 主进程侧的灵感应用本地化文案。
 *
 * 放在独立文件而不是 locale/index.ts：index.ts 会被 renderer 页面（page.ts →
 * locale/renderer.ts）静态引用，而这里的统一查找链依赖 src/locale/index.ts →
 * Setting → node:worker_threads，这条链进浏览器包会在构建期直接失败
 * （"isMainThread" is not exported by __vite-browser-external）。
 * 只有主进程代码（channels.ts / app.ts）可以引用本文件。
 */

import { translateWithDomain } from '../../../../locale/index.js';
import { inspirationTranslations as translations } from './index.js';

/**
 * 走统一查找链的灵感应用文案，语言包可按 inspiration.<key> 覆盖。
 *
 * @param key 文案键
 * @param params `${name}` 形式的占位参数
 */
export function t(key: string, params?: Record<string, string | number>): string {
    return translateWithDomain(key, translations, params, undefined, 'inspiration');
}
