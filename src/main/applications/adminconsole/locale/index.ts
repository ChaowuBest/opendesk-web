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

import { createToolDisplayNameArgs } from '../../../../common/tool-display-name.js';
import { translateWithDomain } from '../../../../locale/index.js';
import { zhCn } from './zh-cn.js';
import { enUs } from './en-us.js';

export const displayNameArgs = createToolDisplayNameArgs(zhCn, enUs);

const translations: Record<string, Record<string, string>> = {
    'zh-CN': zhCn,
    'en-US': enUs
};

export function t(key: string, params?: Record<string, string | number>): string {
    return translateWithDomain(key, translations, params, undefined, 'adminconsole');
}
