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
 * 自动化任务模板的结构化定义。标题 / 描述 / 默认内容属于用户可见文案，
 * 统一放在 locale 的 template.<id>.title / .description / .content 词条中，
 * renderer 通过翻译器按模板 id 取词。
 */

export const TEMPLATE_CATEGORIES = ['work', 'study', 'life', 'news', 'fun', 'creative'] as const;

export interface TodoTemplate {
    id: string;
    category: (typeof TEMPLATE_CATEGORIES)[number];
    triggerType: 'scheduled' | 'cron' | 'event';
    /** 无法用单个固定时间表示的周期规则 */
    cronExpression?: string;
    /** cron builder 的默认模式 */
    defaultCronMode?: string;
    /** cron builder 的默认本地时间（小时） */
    defaultLocalHour?: number;
    /** cron builder 的默认本地时间（分钟） */
    defaultLocalMinute?: number;
    /** cron builder 的默认星期选择 (0=日, 1=一, ..., 6=六) */
    defaultDows?: number[];
    /** event 类型的默认 bundleName */
    defaultBundleName?: string;
    /** event 类型的默认 eventName */
    defaultEventName?: string;
}

const daily = {
    triggerType: 'cron',
    defaultCronMode: 'daily',
    defaultLocalHour: 9
} as const;

export const TODO_TEMPLATES: TodoTemplate[] = [
    {
        id: 'tpl-interview-prep',
        triggerType: 'cron',
        cronExpression: '0 */2 * * 1-5',
        category: 'study'
    },

    // ========== 定时任务 (scheduled) ==========
    {
        id: 'tpl-meeting-prep',
        triggerType: 'scheduled',
        category: 'work'
    },
    {
        id: 'tpl-health-checkup',
        triggerType: 'scheduled',
        category: 'life'
    },

    // ========== 周期任务 (cron) ==========
    {
        id: 'tpl-daily-ai-news',
        triggerType: 'cron',
        category: 'news',
        defaultCronMode: 'daily',
        defaultLocalHour: 8,
        defaultLocalMinute: 30
    },
    {
        id: 'tpl-daily-english',
        triggerType: 'cron',
        category: 'study',
        defaultCronMode: 'daily',
        defaultLocalHour: 7,
        defaultLocalMinute: 0
    },
    {
        id: 'tpl-weekly-report',
        triggerType: 'cron',
        category: 'work',
        defaultCronMode: 'weekly',
        defaultLocalHour: 17,
        defaultLocalMinute: 0,
        defaultDows: [5]
    },
    {
        id: 'tpl-daily-question',
        triggerType: 'cron',
        category: 'fun',
        defaultCronMode: 'daily',
        defaultLocalHour: 9,
        defaultLocalMinute: 0
    },
    {
        id: 'tpl-bedtime-story',
        triggerType: 'cron',
        category: 'life',
        defaultCronMode: 'daily',
        defaultLocalHour: 20,
        defaultLocalMinute: 30
    },
    {
        id: 'tpl-movie-recommend',
        triggerType: 'cron',
        category: 'life',
        defaultCronMode: 'weekly',
        defaultLocalHour: 19,
        defaultLocalMinute: 0,
        defaultDows: [5]
    },
    {
        id: 'tpl-parent-reminder',
        triggerType: 'cron',
        category: 'life',
        defaultCronMode: 'weekly',
        defaultLocalHour: 10,
        defaultLocalMinute: 0,
        defaultDows: [0]
    },
    {
        id: 'tpl-history-today',
        triggerType: 'cron',
        category: 'news',
        defaultCronMode: 'daily',
        defaultLocalHour: 8,
        defaultLocalMinute: 0
    },

    // ========== 按需触发任务 (event) ==========
    {
        id: 'tpl-new-email-summary',
        triggerType: 'event',
        category: 'work',
        defaultBundleName: 'mailbox',
        defaultEventName: 'newEmailCountsUpdated'
    },
    {
        id: 'tpl-wallpaper-gen',
        triggerType: 'event',
        category: 'creative'
    },
    // 每日定时任务
    { id: 'tpl-agenda', category: 'work', ...daily },
    { id: 'tpl-competitors', category: 'work', ...daily },
    { id: 'tpl-minutes', category: 'work', ...daily },
    { id: 'tpl-repo', category: 'work', ...daily },
    { id: 'tpl-reading', category: 'study', ...daily }
];
