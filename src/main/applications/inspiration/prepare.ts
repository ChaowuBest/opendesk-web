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

import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
    inspirationPreviewFileTypeFor,
    localizeInspirationText,
    type InspirationCase,
    type InspirationPreviewContent,
    type InspirationPreviewEntry
} from './common.js';
import type { InspirationLaunchRequest, InspirationPreviewTarget, PreparedInspirationDraft } from './contracts.js';
import { loadInspirationCatalog, resolveInspirationAsset, type LoadedInspirationCase } from './catalog.js';
import { inspirationPreviewUrl, type InspirationPreviewCaseEntry } from './preview-protocol.js';
import type { CommunityInspirationStore } from './community.js';
import { logger } from '../../utils/logger.js';

const requestSchema = z
    .object({
        caseId: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
        requestId: z.uuid(),
        action: z.enum(['task', 'chat', 'attach']),
        targetTaskId: z.string().min(1).max(200).optional(),
        prompt: z.string().trim().min(1).max(30000).optional(),
        inputPaths: z.record(z.string(), z.string().min(1).max(4000)).optional(),
        inputValues: z.record(z.string(), z.string().max(10000)).optional(),
        useSampleInputs: z.boolean().optional()
    })
    .strict();

const storedPathSchema = z
    .string()
    .min(1)
    .max(4000)
    .refine((value) => path.isAbsolute(value));
const sourceSchema = z
    .object({
        caseId: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
        version: z.number().int().positive(),
        agentRef: z.string().min(1).max(200).nullable()
    })
    .strict();
const receiptSchema = z
    .object({
        schemaVersion: z.literal(1),
        ...sourceSchema.shape,
        executionAgent: z.literal('main'),
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        draft: z
            .object({
                taskId: z.string().min(1).max(200).optional(),
                prompt: z.string().min(1),
                filePaths: z.array(storedPathSchema).max(120),
                workspace: storedPathSchema,
                taskWorkspace: storedPathSchema.optional(),
                previewPath: storedPathSchema.optional(),
                source: sourceSchema
            })
            .strict()
    })
    .strict();

type InspirationReceipt = z.infer<typeof receiptSchema>;

/** 线性扫描：整篇长度与最长行都在阈值内才交给 marked 做富文本渲染 */
function isRichMarkdownSafe(content: string): boolean {
    if (content.length > MAX_RICH_MARKDOWN_LENGTH) return false;
    let lineStart = 0;
    for (let index = 0; index <= content.length; index += 1) {
        const character = content.charCodeAt(index);
        if (character === 10 || index === content.length) {
            if (index - lineStart > MAX_RICH_MARKDOWN_LINE_LENGTH) return false;
            lineStart = index + 1;
        }
    }
    return true;
}

export class InspirationError extends Error {
    constructor(public readonly code: string) {
        // Protocol error codes are translated at the GUI boundary.
        super(code);
        this.name = 'InspirationError';
    }
}

interface InspirationServiceOptions {
    catalogDirectory: string;
    runsDirectory: string;
    /** 社区案例存储；注入后已安装的社区案例会并入案例列表（CLI/单测可不传） */
    communityStore?: CommunityInspirationStore;
    getTaskWorkspace?: () => string;
    locale: () => string;
    translate?: (key: string, params: Record<string, string>) => string;
    validateSkills: (skills: InspirationCase['recipe']['skills']) => Promise<void>;
    validateTarget: (taskId: string, expectedWorkspace?: string) => Promise<void>;
    createTask: (workspace: string, title: string) => Promise<string>;
    /** 案例被成功「做同款」（准备好草稿）后的回调，用于记录使用时间戳 */
    onCaseReproduced?: (caseId: string) => void;
}

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_RUN_BYTES = 100 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 2 * 1024 * 1024;
// 详情页内嵌预览读取内容的示例文件（markdown/text/csv 读取为字符串，image/pdf 按大小门控），
// 上限与套版输入的单文件限制保持一致
const MAX_PREVIEW_BYTES = 64 * 1024 * 1024;
// markdown 富文本渲染前的线性门控：marked 的链接解析在超长单行上存在平方级回溯，
// 整篇过长或单行过长时不再渲染富文本，退回纯文本展示
const MAX_RICH_MARKDOWN_LENGTH = 1_000_000;
const MAX_RICH_MARKDOWN_LINE_LENGTH = 20_000;

interface InspirationPreviewFile {
    entry: LoadedInspirationCase;
    type: InspirationPreviewFileType;
    relativePath: string;
}

export class InspirationService {
    private catalog?: Promise<LoadedInspirationCase[]>;
    private pending = new Map<string, { fingerprint: string; promise: Promise<PreparedInspirationDraft> }>();
    private createdTasks = new Map<string, string>();

    constructor(private readonly options: InspirationServiceOptions) {}

    private loadCatalog(): Promise<LoadedInspirationCase[]> {
        if (!this.catalog) {
            this.catalog = this.loadMergedCatalog().catch((error) => {
                this.catalog = undefined;
                throw error;
            });
        }
        return this.catalog;
    }

    /** 内置案例与社区已安装案例合并成一份目录，预览/准备流程对两者一视同仁 */
    private async loadMergedCatalog(): Promise<LoadedInspirationCase[]> {
        const builtin = await loadInspirationCatalog(this.options.catalogDirectory);
        const store = this.options.communityStore;
        if (!store) return builtin;
        const merged = [...builtin];
        const seen = new Set(builtin.map((entry) => entry.manifest.id));
        for (const entry of store.listInstalledCases()) {
            if (seen.has(entry.manifest.id)) {
                // 内置案例优先：社区案例不能顶掉同 id 的第一方案例
                logger.warn(`[inspiration] skip community case ${entry.manifest.id}: id conflicts with builtin case`);
                continue;
            }
            seen.add(entry.manifest.id);
            merged.push(entry);
        }
        return merged;
    }

    /** 社区案例安装/更新后清掉目录缓存，让新案例立刻出现在列表里 */
    invalidateCatalog(): void {
        this.catalog = undefined;
    }

    private async findCase(caseId: string): Promise<LoadedInspirationCase> {
        const entry = (await this.loadCatalog()).find((item) => item.manifest.id === caseId);
        if (!entry) throw new InspirationError('caseNotFound');
        return entry;
    }

    /** 已安装案例列表；社区安装的案例附 installedChannelId（安装来源渠道），供渠道页签过滤展示 */
    async listCases(): Promise<Array<InspirationCase & { installedChannelId?: string }>> {
        return (await this.loadCatalog()).map((entry) =>
            entry.channelId ? { ...entry.manifest, installedChannelId: entry.channelId } : entry.manifest
        );
    }

    /** 详情页示例文件预览的解析规则：只接受 previewEntries 中声明的 file 条目 */
    private async resolvePreviewAsset(caseId: string, assetPath: string): Promise<InspirationPreviewFile> {
        const entry = await this.findCase(caseId);
        const asset = entry.manifest.previewEntries.find(
            (item): item is Extract<InspirationPreviewEntry, { type: 'file' }> =>
                item.type === 'file' && item.path === assetPath
        );
        const type = asset ? inspirationPreviewFileTypeFor(asset.path) : undefined;
        if (!asset || !type) throw new InspirationError('invalidAsset');
        return { entry, type, relativePath: asset.path };
    }

    async getPreview(caseId: string, assetPath: string): Promise<InspirationPreviewContent> {
        const { entry, type, relativePath } = await this.resolvePreviewAsset(caseId, assetPath);
        // HTML 一律走运行态预览：资源经自定义协议由主进程按需加载，复用内置浏览器内核执行脚本
        if (type === 'html') {
            return { type: 'html-live', url: inspirationPreviewUrl(entry.manifest.id, relativePath) };
        }
        const source = await resolveInspirationAsset(entry.directory, relativePath);
        // 图片与 PDF 不经 IPC 传输内容：只返回运行态预览协议的 URL，由渲染层内嵌加载
        if (type === 'image' || type === 'pdf') {
            if ((await fs.stat(source)).size > MAX_PREVIEW_BYTES) throw new InspirationError('fileTooLarge');
            return { type, url: inspirationPreviewUrl(entry.manifest.id, relativePath) };
        }
        if ((await fs.stat(source)).size > MAX_PREVIEW_BYTES) throw new InspirationError('fileTooLarge');
        const content = await fs.readFile(source, 'utf8');
        // 超长内容的 markdown 富文本渲染可能卡住渲染进程，按纯文本展示
        if (type === 'markdown' && !isRichMarkdownSafe(content)) return { type: 'text', content };
        return { type, content };
    }

    /** 运行态预览协议需要 id → 案例目录的映射；目录缓存刷新后应重新调用 */
    async listCaseDirectories(): Promise<InspirationPreviewCaseEntry[]> {
        const entries = await this.loadCatalog();
        return entries.map((entry) => ({ id: entry.manifest.id, directory: entry.directory }));
    }

    /** 在外部程序中打开的预览资源：跳过内嵌预览的大小限制，返回文件绝对路径 */
    async openPreviewExternal(caseId: string, assetPath: string): Promise<string> {
        const { entry, relativePath } = await this.resolvePreviewAsset(caseId, assetPath);
        return resolveInspirationAsset(entry.directory, relativePath);
    }

    /** web / command 预览条目的运行时解析：定位案例目录并校验条目类型，供预览管理器执行 */
    async resolvePreviewTarget(caseId: string, entryIndex: number): Promise<InspirationPreviewTarget> {
        const entry = await this.findCase(caseId);
        const preview = entry.manifest.previewEntries[entryIndex];
        // 类型是开放联合：只有 web / command 条目能交给预览管理器执行
        if (!preview || (preview.type !== 'web' && preview.type !== 'command'))
            throw new InspirationError('invalidAsset');
        return { directory: entry.directory, entry: preview };
    }

    async prepare(raw: InspirationLaunchRequest): Promise<PreparedInspirationDraft> {
        const parsed = requestSchema.safeParse(raw);
        if (!parsed.success) throw new InspirationError('invalidRequest');
        const request = parsed.data;
        const fingerprint = createHash('sha256').update(JSON.stringify(request)).digest('hex');
        const active = this.pending.get(request.requestId);
        if (active) {
            if (active.fingerprint !== fingerprint) throw new InspirationError('requestConflict');
            return active.promise;
        }
        const promise = this.prepareOnce(request, fingerprint);
        this.pending.set(request.requestId, { fingerprint, promise });
        try {
            const draft = await promise;
            this.options.onCaseReproduced?.(request.caseId);
            return draft;
        } finally {
            this.pending.delete(request.requestId);
        }
    }

    private async validateReceiptFile(workspace: string, filePath: string): Promise<void> {
        const relative = path.relative(workspace, filePath);
        if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
            throw new InspirationError('invalidReceipt');
        }
        const stat = await fs.lstat(filePath);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new InspirationError('invalidReceipt');
        const realRelative = path.relative(workspace, await fs.realpath(filePath));
        if (
            !realRelative ||
            realRelative === '..' ||
            realRelative.startsWith(`..${path.sep}`) ||
            path.isAbsolute(realRelative)
        ) {
            throw new InspirationError('invalidReceipt');
        }
    }

    private async readReceipt(
        workspace: string,
        receiptPath: string,
        manifest: InspirationCase,
        request: InspirationLaunchRequest,
        taskWorkspace?: string
    ): Promise<InspirationReceipt | undefined> {
        let workspaceStat;
        try {
            workspaceStat = await fs.lstat(workspace);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
            throw new InspirationError('invalidReceipt');
        }
        try {
            if (!workspaceStat.isDirectory() || workspaceStat.isSymbolicLink()) {
                throw new InspirationError('invalidReceipt');
            }
            if (path.relative(workspace, await fs.realpath(workspace)) !== '') {
                throw new InspirationError('invalidReceipt');
            }
            await this.validateReceiptFile(workspace, receiptPath);
            if ((await fs.stat(receiptPath)).size > MAX_RECEIPT_BYTES) throw new InspirationError('invalidReceipt');
            const receipt = receiptSchema.parse(JSON.parse(await fs.readFile(receiptPath, 'utf8')));
            const { draft } = receipt;
            if (
                path.relative(workspace, draft.workspace) !== '' ||
                draft.taskWorkspace !== taskWorkspace ||
                receipt.caseId !== manifest.id ||
                receipt.version !== manifest.version ||
                receipt.agentRef !== manifest.recipe.agentRef ||
                draft.source.caseId !== receipt.caseId ||
                draft.source.version !== receipt.version ||
                draft.source.agentRef !== receipt.agentRef ||
                (request.action === 'attach' && draft.taskId !== request.targetTaskId) ||
                (request.action === 'chat' && draft.taskId !== undefined)
            ) {
                throw new InspirationError('invalidReceipt');
            }
            const expectedPreviewPath = manifest.template
                ? path.join(workspace, 'template', manifest.template.entry)
                : undefined;
            if (
                draft.previewPath !== expectedPreviewPath ||
                (draft.previewPath && !draft.filePaths.includes(draft.previewPath))
            ) {
                throw new InspirationError('invalidReceipt');
            }
            await Promise.all(draft.filePaths.map((filePath) => this.validateReceiptFile(workspace, filePath)));
            if (draft.previewPath) await this.validateReceiptFile(workspace, draft.previewPath);
            return receipt;
        } catch {
            // An existing run may contain user edits. Never replace it when its
            // receipt is missing or damaged; a fresh request creates a separate run.
            throw new InspirationError('invalidReceipt');
        }
    }

    private async prepareOnce(
        request: InspirationLaunchRequest,
        fingerprint: string
    ): Promise<PreparedInspirationDraft> {
        const { manifest, directory } = await this.findCase(request.caseId);
        await this.options.validateSkills(manifest.recipe.skills);
        if (request.action === 'attach') {
            if (!request.targetTaskId) throw new InspirationError('invalidTarget');
            await this.options.validateTarget(request.targetTaskId);
        }
        let taskWorkspace: string | undefined;
        let runsDirectory = this.options.runsDirectory;
        if (request.action === 'task' && this.options.getTaskWorkspace) {
            const configuredWorkspace = this.options.getTaskWorkspace();
            if (!path.isAbsolute(configuredWorkspace)) throw new InspirationError('invalidWorkspace');
            await fs.mkdir(configuredWorkspace, { recursive: true });
            taskWorkspace = await fs.realpath(configuredWorkspace);
            runsDirectory = path.join(taskWorkspace, 'inspiration');
        }
        await fs.mkdir(runsDirectory, { recursive: true });
        const runsRoot = await fs.realpath(runsDirectory);
        if (taskWorkspace && path.relative(runsDirectory, runsRoot) !== '') {
            throw new InspirationError('invalidWorkspace');
        }
        const workspace = path.join(runsRoot, request.requestId);
        const receiptPath = path.join(workspace, 'inspiration.json');
        const receipt = await this.readReceipt(workspace, receiptPath, manifest, request, taskWorkspace);
        if (receipt) {
            if (receipt.fingerprint !== fingerprint) throw new InspirationError('requestConflict');
            if (request.action === 'task' && receipt.draft.taskId) {
                await this.options.validateTarget(receipt.draft.taskId, taskWorkspace ?? workspace);
            }
            // With strictNullChecks disabled, Zod infers nullable keys as optional.
            // Materialize the required key after validation without changing its value.
            const draft: PreparedInspirationDraft = {
                ...receipt.draft,
                source: {
                    ...receipt.draft.source,
                    agentRef: receipt.draft.source.agentRef
                }
            };
            return this.finishTask(request, draft, receiptPath, fingerprint);
        }

        const copies: Array<{ source: string; relative: string }> = [];
        const inputDescriptions: string[] = [];
        for (const input of manifest.inputs) {
            const value = request.inputValues?.[input.id]?.trim();
            if (input.type === 'text') {
                if (input.required && !value) throw new InspirationError('missingInput');
                if (value)
                    inputDescriptions.push(
                        `${localizeInspirationText(input.label, manifest.languages, this.options.locale())}: ${value}`
                    );
                continue;
            }
            let source = request.inputPaths?.[input.id];
            if (!source && request.useSampleInputs && input.samplePath) {
                source = await resolveInspirationAsset(directory, input.samplePath);
            }
            if (!source) {
                if (input.required) throw new InspirationError('missingInput');
                continue;
            }
            const extension = path.extname(source).toLowerCase();
            if (input.accept?.length && !input.accept.includes(extension)) throw new InspirationError('invalidInput');
            const relative = path.join('inputs', `${input.id}${extension}`);
            copies.push({ source, relative });
            inputDescriptions.push(
                `${localizeInspirationText(input.label, manifest.languages, this.options.locale())}: ${path.join(workspace, relative)}`
            );
        }
        for (const asset of manifest.template?.files ?? []) {
            copies.push({
                source: await resolveInspirationAsset(directory, asset),
                relative: path.join('template', asset)
            });
        }
        let bytes = 0;
        for (const copy of copies) {
            const stat = await fs.stat(copy.source);
            if (!stat.isFile()) throw new InspirationError('invalidInput');
            bytes += stat.size;
            if (stat.size > MAX_FILE_BYTES || bytes > MAX_RUN_BYTES) throw new InspirationError('fileTooLarge');
        }

        const previewPath = manifest.template ? path.join(workspace, 'template', manifest.template.entry) : undefined;
        const context = {
            workspace: taskWorkspace ?? workspace,
            outputDirectory: workspace,
            template: previewPath ?? '',
            inputs: inputDescriptions.join('\n'),
            outputs: manifest.outputs.join(', ')
        };
        const contextText =
            this.options.translate?.('renderer.inspiration.executionContext', context) ?? JSON.stringify(context);
        const requiredSkills = manifest.recipe.skills.map((skill) => `${skill.bundleName}/${skill.name}`).join(', ');
        const skillsText = requiredSkills
            ? (this.options.translate?.('renderer.inspiration.skillContext', { skills: requiredSkills }) ??
              requiredSkills)
            : '';
        const draft: PreparedInspirationDraft = {
            prompt: [
                request.prompt ??
                    localizeInspirationText(manifest.recipe.prompt, manifest.languages, this.options.locale()),
                contextText,
                skillsText
            ]
                .filter(Boolean)
                .join('\n\n'),
            filePaths: copies
                .filter((copy) => copy.relative.startsWith(`inputs${path.sep}`))
                .map((copy) => path.join(workspace, copy.relative)),
            workspace,
            ...(taskWorkspace ? { taskWorkspace } : {}),
            previewPath,
            source: { caseId: manifest.id, version: manifest.version, agentRef: manifest.recipe.agentRef },
            ...(request.action === 'attach' ? { taskId: request.targetTaskId } : {})
        };
        // The entry is a normal file attachment. Sibling resources keep their relative
        // paths and remain subject to the task's existing file permissions.
        if (previewPath) draft.filePaths.push(previewPath);
        const staging = await fs.mkdtemp(path.join(runsRoot, '.prepare-'));
        try {
            for (const copy of copies) {
                const destination = path.join(staging, copy.relative);
                await fs.mkdir(path.dirname(destination), { recursive: true });
                await fs.copyFile(copy.source, destination);
            }
            await this.writeReceipt(path.join(staging, 'inspiration.json'), fingerprint, draft);
            await fs.rename(staging, workspace);
        } catch (error) {
            await fs.rm(staging, { recursive: true, force: true });
            throw error;
        }
        return this.finishTask(request, draft, receiptPath, fingerprint);
    }

    private async finishTask(
        request: InspirationLaunchRequest,
        draft: PreparedInspirationDraft,
        receiptPath: string,
        fingerprint: string
    ): Promise<PreparedInspirationDraft> {
        if (request.action === 'task' && !draft.taskId) {
            const { manifest } = await this.findCase(request.caseId);
            const existingTaskId = this.createdTasks.get(request.requestId);
            const taskWorkspace = draft.taskWorkspace ?? draft.workspace;
            if (existingTaskId) await this.options.validateTarget(existingTaskId, taskWorkspace);
            draft.taskId =
                existingTaskId ??
                (await this.options.createTask(
                    taskWorkspace,
                    localizeInspirationText(manifest.title, manifest.languages, this.options.locale())
                ));
            // Keep the ID if persisting the receipt fails, so an in-process retry cannot
            // create another task. A shared workspace is not a task identity.
            this.createdTasks.set(request.requestId, draft.taskId);
            await this.writeReceipt(receiptPath, fingerprint, draft);
            this.createdTasks.delete(request.requestId);
        }
        return draft;
    }

    private async writeReceipt(
        receiptPath: string,
        fingerprint: string,
        draft: PreparedInspirationDraft
    ): Promise<void> {
        const temporaryPath = `${receiptPath}.${randomUUID()}.tmp`;
        const content = JSON.stringify(
            {
                schemaVersion: 1,
                ...draft.source,
                executionAgent: 'main',
                fingerprint,
                draft
            },
            null,
            4
        );
        let temporaryFile: Awaited<ReturnType<typeof fs.open>> | undefined;
        let created = false;
        try {
            temporaryFile = await fs.open(temporaryPath, 'wx', 0o600);
            created = true;
            await temporaryFile.writeFile(content, { encoding: 'utf8' });
            await temporaryFile.close();
            temporaryFile = undefined;
            await fs.rename(temporaryPath, receiptPath);
            created = false;
        } finally {
            if (temporaryFile) await temporaryFile.close().catch(() => {});
            if (created) await fs.rm(temporaryPath, { force: true }).catch(() => {});
        }
    }
}
