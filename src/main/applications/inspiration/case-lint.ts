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

import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
    InspirationCaseSchema,
    InspirationCommunityCaseEntrySchema,
    knownInspirationPreviewEntryTypes
} from './common.js';

type SchemaIssue = z.ZodError['issues'][number];

interface ReferencedPath {
    field: string;
    value: string;
    // outputs 是任务运行时写在案例目录里的预期产物，发布前不要求已经存在，只约束不能逃出目录
    mustExist: boolean;
}

interface LocalizedTextField {
    field: string;
    value: Record<string, unknown>;
}

export interface InspirationCatalogLintOptions {
    /** 清单的来源地址；缺省视为本地文件。只有本地或非 https 来源的清单才允许条目使用明文 http 下载地址 */
    catalogUrl?: string;
    /** 发布前校验：不论清单从哪里加载，都要求条目使用 https 下载地址 */
    requireHttpsDownloadUrl?: boolean;
}

function describeError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function asArray(value: unknown): unknown[] {
    return Array.isArray(value) ? value : [];
}

/** 把 zod issue 列表转成「字段路径: 原因」；联合类型逐分支展开，避免只报一句 Invalid input */
function describeIssues(issues: SchemaIssue[], field: string): string[] {
    return issues.flatMap((issue) => {
        if (issue.code === 'invalid_union') return issue.errors.flatMap((branch) => describeIssues(branch, field));
        // invalid_key 自身的 message 只是笼统的 Invalid key in record，具体原因在嵌套 issue 里
        const detail =
            issue.code === 'invalid_key' ? issue.issues.map((nested) => nested.message).join('; ') : issue.message;
        let location = '';
        for (const segment of issue.path) {
            const part = String(segment);
            location += /^\d+$/.test(part) ? `[${part}]` : `${location ? '.' : ''}${part}`;
        }
        const heading = [field, location].filter(Boolean).join(': ');
        return [heading ? `${heading}: ${detail}` : detail];
    });
}

function readJsonDocument(file: string, problems: string[]): unknown {
    const name = path.basename(file);
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
        problems.push(`cannot read ${name}: ${describeError(error)}`);
        return undefined;
    }
    try {
        return JSON.parse(text);
    } catch (error) {
        problems.push(`${name} is not valid JSON: ${describeError(error)}`);
        return undefined;
    }
}

/** 解析案例包内的相对路径：拒绝绝对路径与 `..`，任何引用都不允许落到案例目录之外 */
function resolveCasePath(directory: string, assetPath: string): string | undefined {
    if (path.isAbsolute(assetPath) || /^[a-zA-Z]:/.test(assetPath) || assetPath.split(/[\\/]/).includes('..')) {
        return undefined;
    }
    return path.resolve(directory, assetPath);
}

function collectReferencedPaths(manifest: Record<string, unknown>): ReferencedPath[] {
    const references: ReferencedPath[] = [];
    const add = (field: string, value: unknown, mustExist = true) => {
        if (typeof value === 'string') references.push({ field, value, mustExist });
    };
    asArray(manifest.files).forEach((value, index) => add(`files[${index}]`, value));
    asArray(manifest.previewEntries).forEach((entry, index) => {
        const record = asRecord(entry);
        if (record?.type === 'file') add(`previewEntries[${index}].path`, record.path);
    });
    asArray(manifest.outputs).forEach((output, index) => add(`outputs[${index}].path`, asRecord(output)?.path, false));
    asArray(manifest.inputs).forEach((input, index) => add(`inputs[${index}].samplePath`, asRecord(input)?.samplePath));
    const template = asRecord(manifest.template);
    if (template) {
        add('template.entry', template.entry);
        asArray(template.files).forEach((value, index) => add(`template.files[${index}]`, value));
    }
    return references;
}

function describePathProblems(directory: string, manifest: Record<string, unknown>): string[] {
    const problems: string[] = [];
    for (const { field, value, mustExist } of collectReferencedPaths(manifest)) {
        const resolved = resolveCasePath(directory, value);
        if (resolved === undefined) {
            problems.push(`${field} "${value}" escapes the case directory`);
            continue;
        }
        if (!mustExist) continue;
        const stats = fs.statSync(resolved, { throwIfNoEntry: false });
        if (!stats) problems.push(`${field} "${value}" does not exist in the case directory`);
        else if (!stats.isFile()) problems.push(`${field} "${value}" is not a regular file`);
    }
    return problems;
}

function collectLocalizedTexts(manifest: Record<string, unknown>): LocalizedTextField[] {
    const fields: LocalizedTextField[] = [];
    const add = (field: string, value: unknown) => {
        const record = asRecord(value);
        if (record) fields.push({ field, value: record });
    };
    add('title', manifest.title);
    add('description', manifest.description);
    add('author.name', asRecord(manifest.author)?.name);
    add('institution.name', asRecord(manifest.institution)?.name);
    asArray(manifest.previewEntries).forEach((entry, index) => {
        const record = asRecord(entry);
        add(`previewEntries[${index}].title`, record?.title);
        add(`previewEntries[${index}].description`, record?.description);
    });
    asArray(manifest.inputs).forEach((input, index) => {
        const record = asRecord(input);
        add(`inputs[${index}].label`, record?.label);
        add(`inputs[${index}].description`, record?.description);
    });
    add('recipe.prompt', asRecord(manifest.recipe)?.prompt);
    return fields;
}

function describeTextProblems(manifest: Record<string, unknown>, languages: string[]): string[] {
    // 与 localizeInspirationText 一致：语种码比较不区分大小写
    const normalize = (code: string): string => code.trim().toLowerCase();
    return collectLocalizedTexts(manifest).flatMap(({ field, value }) => {
        const entries = new Map(Object.entries(value).map(([code, text]) => [normalize(code), text]));
        return languages
            .filter((language) => {
                const text = entries.get(normalize(language));
                return typeof text !== 'string' || text.trim().length === 0;
            })
            .map((language) => `${field} is missing a non-empty translation for declared language "${language}"`);
    });
}

/**
 * 校验一个案例目录（含 manifest.json），返回全部问题的描述；空数组表示通过。
 * 运行态的 schema 刻意保持宽松，这里按发布标准收紧：引用的文件必须存在、多语种文案必须覆盖全部声明语种。
 */
export function lintInspirationCaseDirectory(directory: string): string[] {
    const problems: string[] = [];
    const manifestPath = path.join(directory, 'manifest.json');
    if (!fs.existsSync(manifestPath)) return ['manifest.json not found'];
    const raw = readJsonDocument(manifestPath, problems);
    if (raw === undefined) return problems;
    const manifest = asRecord(raw);
    if (!manifest) return [...problems, 'manifest.json must contain a JSON object'];
    const parsed = InspirationCaseSchema.safeParse(raw);
    if (!parsed.success) problems.push(...describeIssues(parsed.error.issues, ''));
    problems.push(...describePreviewEntryTypeProblems(manifest));
    // 路径与文案检查直接基于原始 JSON：schema 报错时也一并给出，作者可以一次改完
    problems.push(...describePathProblems(directory, manifest));
    const languages = parsed.success
        ? parsed.data.languages
        : asArray(manifest.languages).filter((code): code is string => typeof code === 'string');
    problems.push(...describeTextProblems(manifest, languages));
    return problems;
}

/** 预览条目类型是开放联合：运行态容忍未知类型，但发布前只允许当前版本认识的类型 */
function describePreviewEntryTypeProblems(manifest: Record<string, unknown>): string[] {
    const problems: string[] = [];
    asArray(manifest.previewEntries).forEach((entry, index) => {
        const type = asRecord(entry)?.type;
        if (typeof type === 'string' && !knownInspirationPreviewEntryTypes.includes(type)) {
            problems.push(
                `previewEntries[${index}].type: Unsupported preview entry type "${type}" (expected ${knownInspirationPreviewEntryTypes.join(', ')})`
            );
        }
    });
    return problems;
}

function urlProtocol(value: string): string | undefined {
    try {
        return new URL(value).protocol;
    } catch {
        return undefined;
    }
}

/** 缩略图地址：绝对 http(s) 地址，或相对清单地址的路径；与运行时 resolveInspirationThumbnailUrl 的取舍一致 */
function isThumbnailUrlValid(thumbnailUrl: string): boolean {
    const isAbsolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(thumbnailUrl) || thumbnailUrl.startsWith('//');
    if (!isAbsolute) return true;
    try {
        const protocol = new URL(thumbnailUrl, 'https://opendesk.invalid/').protocol;
        return protocol === 'http:' || protocol === 'https:';
    } catch {
        return false;
    }
}

/** 校验一份社区案例清单文件，返回全部问题的描述；空数组表示通过 */
export function lintInspirationCatalogFile(file: string, options: InspirationCatalogLintOptions = {}): string[] {
    const problems: string[] = [];
    const raw = readJsonDocument(file, problems);
    if (raw === undefined) return problems;
    const catalog = asRecord(raw);
    if (!catalog) return [...problems, 'catalog must contain a JSON object'];
    if (catalog.schemaVersion !== 1) problems.push('catalog must declare schemaVersion 1');
    for (const key of Object.keys(catalog).filter((key) => key !== 'schemaVersion' && key !== 'cases')) {
        problems.push(`catalog must not contain unexpected key "${key}"`);
    }
    if (!Array.isArray(catalog.cases)) return [...problems, 'catalog must contain a cases array'];
    if (catalog.cases.length > 1000) {
        problems.push(`catalog declares ${catalog.cases.length} cases; at most 1000 are allowed`);
    }
    // 与运行时同一规则：只有本地或非 https 来源的清单才放行明文 http 下载地址；发布前校验一律要求 https
    const allowHttp =
        options.requireHttpsDownloadUrl !== true && (!options.catalogUrl || !/^https:\/\//i.test(options.catalogUrl));
    const seen = new Map<string, number>();
    catalog.cases.forEach((item, index) => {
        const label = `cases[${index}] (entry #${index + 1})`;
        const parsed = InspirationCommunityCaseEntrySchema.safeParse(item);
        if (!parsed.success) {
            problems.push(...describeIssues(parsed.error.issues, label));
            return;
        }
        const entry = parsed.data;
        const protocol = urlProtocol(entry.downloadUrl);
        if (protocol !== 'https:' && !(allowHttp && protocol === 'http:')) {
            problems.push(
                `${label}: downloadUrl must use ${allowHttp ? 'http or https' : 'https'}: ${entry.downloadUrl}`
            );
        }
        if (entry.thumbnailUrl !== undefined && !isThumbnailUrlValid(entry.thumbnailUrl)) {
            problems.push(
                `${label}: thumbnailUrl must be an absolute http(s) URL or a relative path: ${entry.thumbnailUrl}`
            );
        }
        const firstSeen = seen.get(entry.id);
        if (firstSeen !== undefined) {
            problems.push(`${label}: duplicate case id "${entry.id}" (already declared by entry #${firstSeen})`);
        } else {
            seen.set(entry.id, index + 1);
        }
    });
    return problems;
}
