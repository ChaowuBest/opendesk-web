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

import { z } from 'zod';

/**
 * 系统默认（官方）灵感社区来源的稳定 id。
 * 放在 common.ts：渲染层（灵感页渠道页签按它兜底历史案例的归属展示）与主进程
 * （下载安装时记录来源渠道）共用；这里不依赖 node 内置模块，可进 renderer 构建链。
 * community.ts / channels.ts 就近 re-export，主进程侧引用不必跨文件。
 */
export const OFFICIAL_INSPIRATION_CHANNEL_ID = 'official';

export const InspirationLocalizedTextSchema = z
    .object({
        'zh-CN': z.string().min(1),
        'en-US': z.string().min(1)
    })
    .strict();

const identifier = z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .max(100);

export const InspirationAssetPathSchema = z
    .string()
    .min(1)
    .max(500)
    .refine(
        (value) =>
            !/[\\:%?#]/.test(value) &&
            ![...value].some((character) => character.charCodeAt(0) <= 31 || character.charCodeAt(0) === 127) &&
            value
                .split('/')
                .every(
                    (segment) =>
                        segment.length > 0 &&
                        segment !== '.' &&
                        segment !== '..' &&
                        !/[. ]$/.test(segment) &&
                        !/[<>"|*]/.test(segment) &&
                        !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(segment)
                ),
        'Asset paths must be portable relative file paths within the case directory'
    );

const fileType = z.enum(['html', 'markdown', 'text', 'csv']);

// 分类缺省或不在枚举中时统一兜底为 other，避免社区条目因分类演进而整体不可用
const inspirationCategory = z
    .enum(['analysis', 'productivity', 'website', 'games', 'image', 'video', 'music', '3d-model', 'other'])
    .catch('other');

// 案例支持语言（见 spec 4.3）：开放语言码，仅约束形式为「主码-子标签」完整形式。
// 未声明时缺省仅支持中文；声明了但内容非法（空数组/重复/超限/非法码）则校验失败，
// 与 category 的静默兜底策略不同，避免作者笔误悄悄收窄或污染语言筛选结果。
const inspirationLanguages = z
    .array(z.string().regex(/^[a-z]{2,3}-[A-Za-z0-9]{1,8}$/))
    .min(1)
    .max(10)
    .superRefine((list, context) => {
        if (new Set(list).size !== list.length) {
            context.addIssue({ code: 'custom', message: 'Case languages must be unique' });
        }
    })
    .optional()
    .transform((list) => list ?? ['zh-CN']);

export const InspirationCaseSchema = z
    .object({
        schemaVersion: z.literal(1),
        id: identifier,
        version: z.number().int().positive(),
        kind: z.enum(['recipe', 'template']),
        title: InspirationLocalizedTextSchema,
        description: InspirationLocalizedTextSchema,
        category: inspirationCategory,
        languages: inspirationLanguages,
        author: z
            .object({
                name: z.string().min(1).max(100),
                source: z.enum(['builtin', 'remote'])
            })
            .strict(),
        preview: z
            .object({
                files: z
                    .array(
                        z
                            .object({
                                path: InspirationAssetPathSchema,
                                type: fileType,
                                title: InspirationLocalizedTextSchema
                            })
                            .strict()
                    )
                    .min(1)
                    .max(20)
            })
            .strict(),
        recipe: z
            .object({
                prompt: InspirationLocalizedTextSchema,
                // Reserved: a later version will resolve agentRef to select an expert.
                // v1 preserves this field as metadata and always runs with the main Agent.
                agentRef: z.string().min(1).max(200).nullable().optional().default(null),
                skills: z
                    .array(
                        z
                            .object({
                                bundleName: z.string().min(1).max(200),
                                name: z.string().min(1).max(200)
                            })
                            .strict()
                    )
                    .max(20)
                    .default([])
            })
            .strict(),
        inputs: z
            .array(
                z
                    .object({
                        id: identifier,
                        type: z.enum(['file', 'text']),
                        label: InspirationLocalizedTextSchema,
                        required: z.boolean(),
                        accept: z.array(z.string().regex(/^\.[a-z0-9]+$/i)).optional(),
                        samplePath: InspirationAssetPathSchema.optional()
                    })
                    .strict()
            )
            .max(20),
        outputs: z
            .array(
                z
                    .object({
                        path: InspirationAssetPathSchema,
                        type: fileType,
                        preview: z.literal('browser').optional()
                    })
                    .strict()
            )
            .min(1)
            .max(20),
        template: z
            .object({
                entry: InspirationAssetPathSchema,
                files: z.array(InspirationAssetPathSchema).min(1).max(100)
            })
            .strict()
            .optional()
    })
    .strict()
    .superRefine((value, context) => {
        if (value.kind === 'template' && !value.template) {
            context.addIssue({ code: 'custom', path: ['template'], message: 'Template cases require template assets' });
        }
        if (value.kind === 'recipe' && value.template) {
            context.addIssue({
                code: 'custom',
                path: ['template'],
                message: 'Recipe cases cannot declare template assets'
            });
        }
        if (value.template && !value.template.files.includes(value.template.entry)) {
            context.addIssue({
                code: 'custom',
                path: ['template', 'entry'],
                message: 'Template entry must be listed in files'
            });
        }
        for (const [field, items] of [
            ['inputs', value.inputs.map((input) => input.id)],
            ['outputs', value.outputs.map((output) => output.path)],
            ['template', value.template?.files || []]
        ] as const) {
            if (new Set(items).size !== items.length) {
                context.addIssue({ code: 'custom', path: [field], message: 'Entries must be unique' });
            }
        }
    });

export const InspirationCatalogSchema = z
    .object({
        schemaVersion: z.literal(1),
        cases: z
            .array(
                z
                    .object({
                        id: identifier,
                        version: z.number().int().positive(),
                        manifest: InspirationAssetPathSchema
                    })
                    .strict()
            )
            .max(1000)
    })
    .strict()
    .refine((catalog) => new Set(catalog.cases.map((entry) => entry.id)).size === catalog.cases.length, {
        path: ['cases'],
        message: 'Catalog case IDs must be unique'
    });

// ── 社区灵感案例清单（GitCode release 归档的 catalog.json） ───────────────

export const InspirationCommunityCaseEntrySchema = z
    .object({
        id: identifier,
        version: z.number().int().positive(),
        kind: z.enum(['recipe', 'template']),
        title: InspirationLocalizedTextSchema,
        description: InspirationLocalizedTextSchema,
        category: inspirationCategory,
        languages: inspirationLanguages,
        downloadUrl: z.string().url(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/)
    })
    .strict();

export const InspirationCommunityCatalogSchema = z
    .object({
        schemaVersion: z.literal(1),
        cases: z.array(InspirationCommunityCaseEntrySchema).max(1000)
    })
    .strict()
    .refine((catalog) => new Set(catalog.cases.map((entry) => entry.id)).size === catalog.cases.length, {
        path: ['cases'],
        message: 'Community catalog case IDs must be unique'
    });

export type InspirationCase = z.infer<typeof InspirationCaseSchema>;
export type InspirationCatalog = z.infer<typeof InspirationCatalogSchema>;
export type InspirationLocalizedText = z.infer<typeof InspirationLocalizedTextSchema>;
export type InspirationCommunityCaseEntry = z.infer<typeof InspirationCommunityCaseEntrySchema>;
export type InspirationCommunityCatalog = z.infer<typeof InspirationCommunityCatalogSchema>;

/**
 * 运行态预览 webview 使用的持久化 partition。渲染层（webview 的 partition 属性）与
 * 主进程（session.fromPartition 注册预览协议 handler）必须复用本常量：一旦两侧漂移，
 * handler 会注册到与 webview 不同的 session，协议请求退化为系统外部协议弹窗。
 */
export const INSPIRATION_PREVIEW_PARTITION = 'persist:opendesk-inspiration-preview';

export function localizeInspirationText(value: InspirationLocalizedText, locale = 'en-US'): string {
    return locale.toLowerCase().startsWith('zh') ? value['zh-CN'] : value['en-US'];
}

export function parseInspirationCase(value: unknown): InspirationCase {
    return InspirationCaseSchema.parse(value);
}

export function parseInspirationCatalog(value: unknown): InspirationCatalog {
    return InspirationCatalogSchema.parse(value);
}
