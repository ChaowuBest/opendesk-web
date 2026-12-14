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

import type { CaseRunState } from '../common.js';
import { createTranslator, getLocalePackSnapshot } from '../../../../renderer/locale.js';
import { zhCn } from './zh-cn.js';
import { enUs } from './en-us.js';

const translations: Record<string, Record<string, string>> = {
    'zh-CN': zhCn,
    'en-US': enUs
};

export function createTranslatorForBenchmark(
    localeSetting?: string | { locale?: string; resolved_locale?: string }
): (key: string, params?: Record<string, string | number>) => string {
    return createTranslator(translations, localeSetting, 'benchmark');
}

const legacyExitTemplates = new Map<string, string>();
let legacySnapshot: ReturnType<typeof getLocalePackSnapshot> | undefined;

function legacyExitPhase(line: string, code: string): string | undefined {
    const snapshot = getLocalePackSnapshot();
    if (snapshot !== legacySnapshot) {
        legacySnapshot = snapshot;
        legacyExitTemplates.clear();
        for (const locale of snapshot?.availableLocales ?? Object.keys(translations)) {
            const source = createTranslatorForBenchmark(locale);
            const reason = source('error.scriptExitCode', { code: '${code}' });
            for (const key of ['error.caseRunPrepareFailed', 'error.caseVerifyPrepareFailed']) {
                legacyExitTemplates.set(source(key, { reason }), key);
            }
        }
    }
    return legacyExitTemplates.get(line.replace(code, '${code}'));
}

/** 旧 run.json 只有错误文本。仅转换完整匹配原词条的退出码行，其余诊断照原样显示。 */
export function formatCaseError(
    item: Pick<CaseRunState, 'error' | 'prepareFailure'>,
    t: ReturnType<typeof createTranslatorForBenchmark>
): string {
    const failure = item.prepareFailure;
    if (failure) {
        const reason = 'key' in failure.reason ? t(failure.reason.key, failure.reason.params) : failure.reason.message;
        const phaseKey = failure.phase === 'run' ? 'error.caseRunPrepareFailed' : 'error.caseVerifyPrepareFailed';
        return [...failure.previousErrors, t(phaseKey, { reason })].join('\n');
    }
    if (!item.error) return '';
    const lastLineStart = item.error.lastIndexOf('\n') + 1;
    const line = item.error.slice(lastLineStart);
    const code = line.match(/-?\d+/)?.[0];
    if (!code) return item.error;
    const key = legacyExitPhase(line, code);
    return key
        ? item.error.slice(0, lastLineStart) + t(key, { reason: t('error.scriptExitCode', { code }) })
        : item.error;
}
