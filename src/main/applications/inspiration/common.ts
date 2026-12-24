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
import type { OfficeEditorKind } from '../../../common/officeWebview.js';

/**
 * 系统默认（官方）灵感社区来源的稳定 id。
 * 放在 common.ts：渲染层（灵感页渠道页签按它兜底历史案例的归属展示）与主进程
 * （下载安装时记录来源渠道）共用；这里不依赖 node 内置模块，可进 renderer 构建链。
 */
export const OFFICIAL_INSPIRATION_CHANNEL_ID = 'official';

/** 插件仓库渠道 id 的命名空间前缀，与用户配置的渠道 id 隔离 */
export const INSPIRATION_PLUGIN_CHANNEL_PREFIX = 'plugin:';

/** 渠道 id 是否来自插件注册的灵感仓库 */
export function isPluginInspirationChannelId(channelId: unknown): channelId is string {
    return typeof channelId === 'string' && channelId.startsWith(INSPIRATION_PLUGIN_CHANNEL_PREFIX);
}

// 语种码形式为「主码-子标签」，如 zh-CN、en-US；大小写不敏感，比较时统一小写
const languageCodePattern = /^[a-z]{2,3}-[A-Za-z0-9]{1,8}$/;

/**
 * 文案类型：只面向单一语种时直接给字符串；面向多语种时给「语种码 → 文案」映射。
 * 多语种文案必须覆盖案例声明的全部 languages —— 该约束由校验脚本
 * （scripts/validate-inspiration-cases.ts）在发布前检查；运行态保持宽松，缺失的语种按
 * localizeInspirationText 的回退顺序取值，避免个别语种漏译导致整个案例不可用。
 * 映射中允许出现 languages 之外的语种键。
 */
export const InspirationLocalizedTextSchema = z.union([
    z.string().min(1).max(30000),
    z
        .record(z.string().regex(languageCodePattern), z.string().min(1).max(30000))
        .refine((record) => Object.keys(record).length <= 20, 'Localized text supports at most 20 languages')
]);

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

// 分类缺省或不在枚举中时统一兜底为 other，避免社区条目因分类演进而整体不可用
const inspirationCategory = z
    .enum(['analysis', 'productivity', 'website', 'games', 'image', 'video', 'music', '3d-model', 'other'])
    .catch('other');

// 案例支持语言（见 spec 4.5）：开放语言码，仅约束形式为「主码-子标签」完整形式。
// 未声明时缺省仅支持中文；声明了但内容非法（空数组/重复/超限/非法码）则校验失败，
// 与 category 的静默兜底策略不同，避免作者笔误悄悄收窄或污染语言筛选结果。
const inspirationLanguages = z
    .array(z.string().regex(languageCodePattern))
    .min(1)
    .max(10)
    .superRefine((list, context) => {
        if (new Set(list.map((code) => code.toLowerCase())).size !== list.length) {
            context.addIssue({ code: 'custom', message: 'Case languages must be unique' });
        }
    })
    .optional()
    .transform((list) => list ?? ['zh-CN']);

// Zod 4 中带格式校验的字符串在对象里默认必填，主页需显式 optional 才是可选项
const homepage = z
    .string()
    .url({ protocol: /^https?$/ })
    .max(2000)
    .optional();

/** 作者：名称必填；个人主页可选 */
const inspirationAuthor = z.object({ name: InspirationLocalizedTextSchema, homepage }).strict();

/** 机构：与 author 平级的可选项；机构主页可选 */
const inspirationInstitution = z.object({ name: InspirationLocalizedTextSchema, homepage }).strict();

const previewInterpreter = z.enum(['node', 'python']);

// 预览服务的监听地址与端口由 OpenDesk 分配：作者在 args / previewUrl 中用占位符引用，
// 运行时替换为实际值（同时以 HOST / PORT 环境变量注入），保证服务只监听回环地址
const PREVIEW_HOST_PLACEHOLDER = '${HOST}';
const PREVIEW_PORT_PLACEHOLDER = '${PORT}';
const placeholderPattern = /\$\{([A-Za-z_]+)\}/g;

/**
 * 按引号切分预览启动参数（不经 shell）。规则与常见命令行一致：空白分隔，
 * 单引号内原样保留，双引号内反斜杠仅转义 " 与 \。不支持变量展开与命令替换。
 */
export function splitInspirationPreviewArgs(args: string): string[] {
    const tokens: string[] = [];
    let current = '';
    let quote: '"' | "'" | null = null;
    let started = false;
    for (let index = 0; index < args.length; index += 1) {
        const character = args[index];
        if (quote === "'") {
            if (character === "'") quote = null;
            else current += character;
        } else if (quote === '"') {
            if (character === '"') quote = null;
            else if (character === '\\' && (args[index + 1] === '"' || args[index + 1] === '\\'))
                current += args[++index];
            else current += character;
        } else if (character === '"' || character === "'") {
            quote = character;
            started = true;
        } else if (/\s/.test(character)) {
            if (started) {
                tokens.push(current);
                current = '';
                started = false;
            }
        } else {
            current += character;
            started = true;
        }
    }
    if (quote) throw new Error('Preview args contain an unterminated quote');
    if (started) tokens.push(current);
    return tokens;
}

/** 仅允许引用 HOST / PORT 两个占位符，避免作者依赖未定义的变量 */
function hasUnknownPreviewPlaceholder(value: string): boolean {
    for (const match of value.matchAll(placeholderPattern)) {
        if (match[1] !== 'HOST' && match[1] !== 'PORT') return true;
    }
    return false;
}

/** 把预览条目里的 ${HOST} / ${PORT} 占位符替换为 OpenDesk 分配的实际监听地址与端口 */
export function fillInspirationPreviewPlaceholders(value: string, host: string, port: number): string {
    return value.split(PREVIEW_HOST_PLACEHOLDER).join(host).split(PREVIEW_PORT_PLACEHOLDER).join(String(port));
}

function isLoopbackPreviewUrl(previewUrl: string): boolean {
    try {
        const url = new URL(fillInspirationPreviewPlaceholders(previewUrl, '127.0.0.1', 18080));
        return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    } catch {
        return false;
    }
}

const previewArgs = z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .superRefine((args, context) => {
        if (hasUnknownPreviewPlaceholder(args)) {
            context.addIssue({ code: 'custom', message: 'Preview args may only reference ${HOST} and ${PORT}' });
            return;
        }
        let tokens: string[];
        try {
            tokens = splitInspirationPreviewArgs(args);
        } catch {
            tokens = [];
        }
        // 引号包住的纯空白参数不构成可执行的命令
        if (!tokens.some((token) => token.trim())) {
            context.addIssue({ code: 'custom', message: 'Preview args must contain a command' });
        }
    });

const previewEntryText = {
    title: InspirationLocalizedTextSchema,
    description: InspirationLocalizedTextSchema
};

/** 当前版本认识的预览条目类型；其余类型按扩展类型处理（见 InspirationPreviewEntrySchema） */
export const knownInspirationPreviewEntryTypes: readonly string[] = ['file', 'web', 'command'];

/** 已知类型的预览条目：字段严格校验，多写或漏写字段都按错误报告 */
const knownPreviewEntrySchema = z
    .discriminatedUnion('type', [
        z.object({ type: z.literal('file'), ...previewEntryText, path: InspirationAssetPathSchema }).strict(),
        z
            .object({
                type: z.literal('web'),
                ...previewEntryText,
                interpreter: previewInterpreter,
                args: previewArgs,
                previewUrl: z.string().trim().min(1).max(2000)
            })
            .strict(),
        z
            .object({
                type: z.literal('command'),
                ...previewEntryText,
                interpreter: previewInterpreter,
                args: previewArgs
            })
            .strict()
    ])
    .superRefine((entry, context) => {
        if (entry.type === 'web' && !isLoopbackPreviewUrl(entry.previewUrl)) {
            context.addIssue({
                code: 'custom',
                path: ['previewUrl'],
                message: 'Preview URL must be an http URL on the loopback address'
            });
        }
        if (entry.type === 'file' && !inspirationPreviewFileTypeFor(entry.path)) {
            context.addIssue({
                code: 'custom',
                path: ['path'],
                message:
                    'Preview files must have a supported extension (html, md, txt, log, json, csv, png, jpg, gif, webp, bmp, pptx, xlsx, docx, pdf)'
            });
        }
    });

/**
 * 当前版本尚不认识的预览类型（开放联合的扩展分支）：新版本清单带来的新类型不让整个案例
 * 不可用，运行态归一为 unsupported，只保留可展示的文案与原始类型，由详情页提示升级后查看。
 * 已知类型写错字段时不能落到这里，否则字段错误会被静默降级，因此已知类型一律拒绝。
 */
const unsupportedPreviewEntrySchema = z
    .object({
        type: z.string().min(1).max(50),
        title: InspirationLocalizedTextSchema,
        description: InspirationLocalizedTextSchema
    })
    .loose()
    .refine((entry) => !knownInspirationPreviewEntryTypes.includes(entry.type), {
        message: `Known preview entry types (${knownInspirationPreviewEntryTypes.join(', ')}) must match their own schema`
    })
    .transform((entry) => ({
        type: 'unsupported' as const,
        originalType: entry.type,
        title: entry.title,
        description: entry.description
    }));

/**
 * 详情页预览条目：类型是开放联合（按 type 区分），当前版本认识三种 ——
 * - file：案例包内的示例文件，预览方式按扩展名推断；
 * - web：启动本地服务后内嵌显示的网页；
 * - command：点击「打开」按钮后才执行的一次性命令；
 * 其余类型在运行态归一为 unsupported，发布前由校验脚本（scripts/validate-inspiration-cases.ts）拒绝。
 */
export const InspirationPreviewEntrySchema = z.union([knownPreviewEntrySchema, unsupportedPreviewEntrySchema]);

/**
 * file 预览条目按扩展名推断的预览方式：html / image 按 URL 加载，Office 控件打开已校验的本地文件，
 * CSV 先转为临时工作簿交给 Sheets，markdown / text 读取为字符串交给渲染层展示
 */
export type InspirationPreviewFileType = 'html' | 'markdown' | 'text' | 'csv' | 'image' | OfficeEditorKind;

const previewFileExtensions: Record<string, InspirationPreviewFileType> = {
    html: 'html',
    htm: 'html',
    md: 'markdown',
    markdown: 'markdown',
    txt: 'text',
    text: 'text',
    log: 'text',
    json: 'text',
    csv: 'csv',
    png: 'image',
    jpg: 'image',
    jpeg: 'image',
    gif: 'image',
    webp: 'image',
    bmp: 'image',
    pptx: 'slides',
    docx: 'word',
    xlsx: 'sheets',
    pdf: 'pdf'
};

/** 按扩展名推断示例文件的预览类型；不支持预览的扩展名返回 undefined（不依赖 node:path，可进 renderer） */
export function inspirationPreviewFileTypeFor(filePath: string): InspirationPreviewFileType | undefined {
    const match = /\.([A-Za-z0-9]+)$/.exec(filePath);
    if (!match) return undefined;
    return previewFileExtensions[match[1].toLowerCase()];
}

export const InspirationCaseSchema = z
    .object({
        schemaVersion: z.literal(1),
        id: identifier,
        version: z.number().int().positive(),
        title: InspirationLocalizedTextSchema,
        description: InspirationLocalizedTextSchema,
        category: inspirationCategory,
        languages: inspirationLanguages,
        author: inspirationAuthor,
        institution: inspirationInstitution.optional(),
        previewEntries: z.array(InspirationPreviewEntrySchema).min(1).max(20),
        recipe: z
            .object({
                prompt: InspirationLocalizedTextSchema,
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
        // 产物在运行时才生成，只声明案例目录内的相对路径；文件格式按扩展名推断
        outputs: z.array(InspirationAssetPathSchema).min(1).max(20),
        // 套版案例由 template 是否存在区分，不再单独声明 kind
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
        if (value.template && !value.template.files.includes(value.template.entry)) {
            context.addIssue({
                code: 'custom',
                path: ['template', 'entry'],
                message: 'Template entry must be listed in files'
            });
        }
        value.inputs.forEach((input, index) => {
            // 详情页不再要求用户准备输入：必填输入必须自带示例，「一键做同款」直接使用示例
            if (input.required && !input.samplePath) {
                context.addIssue({
                    code: 'custom',
                    path: ['inputs', index, 'samplePath'],
                    message: 'Required inputs must declare samplePath'
                });
            }
        });
        for (const [field, items] of [
            ['inputs', value.inputs.map((input) => input.id)],
            ['outputs', value.outputs],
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
        title: InspirationLocalizedTextSchema,
        description: InspirationLocalizedTextSchema,
        category: inspirationCategory,
        languages: inspirationLanguages,
        // 缩略图选填：绝对 http(s) 地址，或相对清单地址的路径；写坏按未声明处理
        thumbnailUrl: z.string().trim().min(1).max(2000).optional(),
        downloadUrl: z.string().url(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/)
    })
    .strict();

/**
 * 清单条目经 IPC 返回渲染层时的形态：thumbnail 是主进程预取并内联的缩略图（data URL），
 * channelId 是融合目录给条目标注的来源渠道；均不属于清单文件本身，
 * 渲染层把条目传回主进程下载时按本 schema 解析后丢弃这两个字段。
 */
export const InspirationCommunityCaseCardSchema = InspirationCommunityCaseEntrySchema.extend({
    thumbnail: z.string().max(1_500_000).optional(),
    channelId: z.string().optional()
}).strict();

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

export function parseInspirationCase(value: unknown): InspirationCase {
    return InspirationCaseSchema.parse(value);
}

export function parseInspirationCatalog(value: unknown): InspirationCatalog {
    return InspirationCatalogSchema.parse(value);
}

export type InspirationLocalizedText = z.infer<typeof InspirationLocalizedTextSchema>;
export type InspirationPreviewEntry = z.infer<typeof InspirationPreviewEntrySchema>;
export type InspirationPreviewFileEntry = Extract<InspirationPreviewEntry, { type: 'file' }>;
export type InspirationPreviewWebEntry = Extract<InspirationPreviewEntry, { type: 'web' }>;
export type InspirationPreviewCommandEntry = Extract<InspirationPreviewEntry, { type: 'command' }>;
/** 当前版本不认识的预览类型：运行态由 schema 归一而来（originalType 保留清单里的原始 type），清单中不能直接声明 */
export type InspirationPreviewUnsupportedEntry = Extract<InspirationPreviewEntry, { type: 'unsupported' }>;
/**
 * 详情页示例文件预览结果：HTML / 图片按 URL 加载，Office 只读预览使用本地路径（内容不经 IPC 传输），
 * 其余类型直接给文本内容
 */
export type InspirationPreviewContent =
    | { type: 'markdown'; content: string }
    | { type: 'text'; content: string }
    | { type: 'html-live'; url: string }
    | { type: 'image'; url: string }
    | { type: 'office'; kind: OfficeEditorKind; filePath: string; csvLimit?: { rows: number; columns: number } };
export type InspirationCommunityCaseEntry = z.infer<typeof InspirationCommunityCaseEntrySchema>;
export type InspirationCommunityCaseCard = z.infer<typeof InspirationCommunityCaseCardSchema>;
export type InspirationCommunityCatalog = z.infer<typeof InspirationCommunityCatalogSchema>;

/**
 * 运行态预览 webview 使用的持久化 partition。渲染层（webview 的 partition 属性）与
 * 主进程（session.fromPartition 注册预览协议 handler）必须复用本常量：一旦两侧漂移，
 * handler 会注册到与 webview 不同的 session，协议请求退化为系统外部协议弹窗。
 */
export const INSPIRATION_PREVIEW_PARTITION = 'persist:opendesk-inspiration-preview';

function normalizeLanguageCode(code: string): string {
    return code.trim().toLowerCase();
}

/**
 * 按界面语言取文案。多语种文案的取值顺序：精确匹配 → 同主语言 → en-US → 案例声明语言的
 * 首个可用项 → 映射中的首个可用项；单一字符串直接返回。
 */
export function localizeInspirationText(
    value: InspirationLocalizedText,
    languages: readonly string[] = ['zh-CN'],
    locale = 'en-US'
): string {
    if (typeof value === 'string') return value;
    const entries = Object.entries(value);
    const wanted = normalizeLanguageCode(locale);
    const find = (code: string): string | undefined => {
        const target = normalizeLanguageCode(code);
        return entries.find(([key]) => normalizeLanguageCode(key) === target)?.[1];
    };
    const exact = find(wanted);
    if (exact !== undefined) return exact;
    const primary = wanted.split('-')[0];
    const sameLanguage = entries.find(([key]) => normalizeLanguageCode(key).split('-')[0] === primary)?.[1];
    if (sameLanguage !== undefined) return sameLanguage;
    const english = find('en-US');
    if (english !== undefined) return english;
    for (const code of languages) {
        const text = find(code);
        if (text !== undefined) return text;
    }
    return entries[0]?.[1] ?? '';
}
