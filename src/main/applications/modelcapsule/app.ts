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
 * 本地模型管理应用（modelcapsule）。
 *
 * 实验性应用（isExperimental）：默认关闭，需在系统设置 → 开发与调试 → 实验性功能中
 * 手动开启。开启前不注册模型供应商、不下载/启动 capsule serve；运行时切换开关立即生效。
 *
 * 仅 OpenHarmony 平台可用（isAvailable）。开启后启动时确保 ~/.modelcapsule/capsule 存在
 * （缺失则下载）并拉起 `capsule serve`，渲染层通过主进程代理访问 capsule 的
 * `/manage` 与 `/v1/models` 接口。已安装的对话/嵌入模型会同步注册为 OpenDesk
 * 的模型供应商（modelcapsule），从而出现在模型设置中，并支持一键设为默认模型。
 */

import fs from 'node:fs';
import path from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { BaseApplication, type EventDecl } from '../base.js';
import { t } from './locale/index.js';
import { logger } from '../../utils/logger.js';
import { Setting } from '../../utils/setting.js';
import { toErrorMessage } from '../../../common/utils/error.js';
import { runSettingSideEffects } from '../../utils/setting-side-effects.js';
import { LLM } from '../../aikernel/llm.js';
import { ApplicationRegistry, notifyWorkerSettingUpdate } from '../registry.js';
import { notifyFileMgrEmbeddingConfigChanged } from '../filemgr/embedding-config.js';
import {
    CapsuleServer,
    mergeModelCapsules,
    type CapsuleInstallEvent,
    type CapsuleModelStats,
    type CapsuleServiceState,
    type CapsuleServiceUsage,
    type ModelCapsuleCard
} from './capsule-server.js';
import {
    capsuleDefaultModelField,
    capsuleModelKind,
    clearModelCapsuleProviderSettings,
    isModelCapsuleExperimentalEnabled,
    MODELCAPSULE_PROVIDER_ID,
    modelCapsuleSettingAlias,
    registerModelCapsuleProvider,
    syncModelCapsuleProvider,
    unregisterModelCapsuleProvider,
    type CapsuleModelKind
} from './model-provider.js';

export interface ModelCapsuleCardView extends ModelCapsuleCard {
    /** 对话 / 嵌入模型类型；其它胶囊类型（重排、语音等）不参与模型设置 */
    modelType?: CapsuleModelKind;
    /** 模型在 OpenDesk 设置中的全局别名：`modelcapsule/<alias>` */
    modelAlias?: string;
    /** 当前是否已是系统默认模型（仅已安装的对话/嵌入模型可能为 true） */
    isDefault?: boolean;
}

export interface ModelCapsuleListResult {
    models: ModelCapsuleCardView[];
    warnings: string[];
}

export interface ModelCapsuleApiInfo {
    /** 本地 OpenAI 兼容服务地址（.../v1） */
    baseUrl: string;
    /** 本地服务固定 API Key */
    apiKey: string;
}

export interface ModelCapsuleServiceSwitchResult {
    /** 总开关状态：false 表示本地模型服务系统整体关闭 */
    enabled: boolean;
    state: CapsuleServiceState;
}

export interface ModelCapsuleUsageStats {
    requestsTotal: number;
    failuresTotal: number;
    promptTokens: number;
    completionTokens: number;
    /** 累计处理的 token 总量（即相对云端“节省”的用量） */
    totalTokens: number;
    /** 累计 prefill（TTFT）耗时，毫秒 */
    prefillMs: number;
    /** 累计 decode 耗时，毫秒 */
    decodeMs: number;
    /** 记录了耗时的请求数（均值分母） */
    timedRequests: number;
    /** 与耗时统计同批的 token 累计（速度均值分子） */
    timedPromptTokens: number;
    timedCompletionTokens: number;
    /** 最近 12 个整点小时（旧→新）的请求数 */
    hourly: Array<{ hourStart: number; requests: number }>;
}

export interface ModelCapsuleModelStats extends ModelCapsuleUsageStats {
    id: string;
    type: string;
    state: string;
    failure: string;
    rssMb: number;
    uptimeSeconds: number;
    inflight: number;
    queued: number;
    running: boolean;
}

export interface ModelCapsuleServiceStats extends ModelCapsuleUsageStats {
    /** 总开关是否开启 */
    serviceEnabled: boolean;
    /** 本地模型服务当前状态 */
    status: CapsuleServiceState['status'];
    uptimeSeconds: number;
    /** 当前运行中的模型数 */
    runningModels: number;
    /** 各模型的独立用量与状态 */
    models: ModelCapsuleModelStats[];
}

const SERVICE_SETTINGS_FILE = 'service-settings.json';

function normalizeModelId(id: unknown): string {
    if (typeof id !== 'string') throw new Error(t('error.invalidModelId'));
    const normalized = id.trim();
    if (!normalized) throw new Error(t('error.invalidModelId'));
    return normalized;
}

/** 与本应用修改相关的设置快照：用于判断是否需要触发设置生效副作用 */
function modelSettingsSignature(data: ReturnType<Setting['getData']>): string {
    return JSON.stringify({
        providers: data.providers,
        models: data.models,
        default_model: data.default_model,
        default_quick_model: data.default_quick_model,
        default_embedding_model: data.default_embedding_model,
        default_reranker_model: data.default_reranker_model,
        default_intent_parsing_model: data.default_intent_parsing_model,
        default_vision_model: data.default_vision_model
    });
}

// 实验性应用开关的运行时变化只订阅一次：Setting.afterSetDataCallbacks 没有移除接口，
// 而应用实例可能被重复构造（初始化重入、测试），逐实例订阅会随实例数累积。
let experimentalSwitchSubscribed = false;

/** 实验性应用开关变化后通知当前注册中的实例立即生效 */
function subscribeExperimentalSwitchChange(): void {
    if (experimentalSwitchSubscribed) return;
    experimentalSwitchSubscribed = true;
    Setting.afterSetDataCallbacks.push(() => {
        const application = ApplicationRegistry.getApplication(ModelCapsuleApplication.bundleName);
        if (application instanceof ModelCapsuleApplication) {
            void application.applyExperimentalSwitchChange().catch((error) => {
                logger.warn(`[modelcapsule] apply experimental switch change failed: ${toErrorMessage(error)}`);
            });
        }
    });
}

export class ModelCapsuleApplication extends BaseApplication {
    static bundleName: string = 'modelcapsule';

    private readonly capsule: CapsuleServer;
    private readonly installing = new Set<string>();
    private readonly upgrading = new Set<string>();
    private readonly uninstalling = new Set<string>();
    private serviceEnabled = true;
    /** 上次对齐时实验性应用开关的状态；worker/不可用平台实例不参与启停，保持 false */
    private experimentalEnabled = false;
    /** 设置生效副作用的串行队列：避免连续操作时多条副作用链交错执行 */
    private sideEffectChain: Promise<void> = Promise.resolve();

    constructor() {
        super('modelcapsule');
        this.capsule = new CapsuleServer({
            onStateChange: (state) => {
                this.sendEventToSubscribers('serviceStateChanged', state);
            }
        });
        this.serviceEnabled = this.readServiceEnabled();
        // 内置应用构造函数在 isAvailable 校验前执行、且 worker 线程也会实例化应用类：
        // 仅主进程且 OpenHarmony 平台才读写实验性开关与注册模型供应商，
        // 避免不可用平台/worker 产生设置副作用
        if (isMainThread && this.isAvailable()) {
            this.experimentalEnabled = isModelCapsuleExperimentalEnabled();
            if (this.serviceEnabled && this.experimentalEnabled) {
                try {
                    registerModelCapsuleProvider();
                } catch (error) {
                    logger.warn(`[modelcapsule] register model provider failed: ${toErrorMessage(error)}`);
                }
            } else {
                // 实验性开关未开启（默认）或总开关关闭时清理历史设置，
                // 避免模型选择器残留已经不可用的本地模型
                this.clearProviderSettingsIfNeeded();
            }
            subscribeExperimentalSwitchChange();
        }
    }

    private clearProviderSettingsIfNeeded(): void {
        const data = Setting.getInstance().getData();
        // 只清理仍由本应用托管（auth_provider 匹配）的供应商，用户改成普通 API Key 配置的保留不动
        const hasOwnedProvider = data.providers.some(
            (provider) =>
                provider.name === MODELCAPSULE_PROVIDER_ID && provider.auth_provider === MODELCAPSULE_PROVIDER_ID
        );
        if (!hasOwnedProvider) return;
        try {
            clearModelCapsuleProviderSettings();
        } catch (error) {
            logger.warn(`[modelcapsule] clear provider settings failed: ${toErrorMessage(error)}`);
        }
    }

    private serviceSettingsPath(): string {
        return path.join(this.getDataDirectory(), SERVICE_SETTINGS_FILE);
    }

    /** 读取持久化在应用数据目录中的总开关状态；缺省（含读取失败）视为开启 */
    private readServiceEnabled(): boolean {
        if (!isMainThread || !this.isAvailable()) return true;
        try {
            const file = this.serviceSettingsPath();
            if (!fs.existsSync(file)) return true;
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { enabled?: unknown };
            return parsed?.enabled !== false;
        } catch (error) {
            logger.warn(`[modelcapsule] read service switch failed: ${toErrorMessage(error)}`);
            return true;
        }
    }

    private writeServiceEnabled(enabled: boolean): void {
        const file = this.serviceSettingsPath();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tempFile = `${file}.${process.pid}.tmp`;
        try {
            fs.writeFileSync(tempFile, `${JSON.stringify({ enabled }, null, 2)}\n`, 'utf8');
            fs.renameSync(tempFile, file);
        } catch (error) {
            try {
                fs.rmSync(tempFile, { force: true });
            } catch {
                /* best-effort cleanup */
            }
            throw error;
        }
    }

    private assertServiceEnabled(): void {
        if (!isModelCapsuleExperimentalEnabled()) {
            throw new Error(t('error.experimentalDisabled'));
        }
        if (!this.serviceEnabled) {
            throw new Error(t('error.serviceDisabled'));
        }
    }

    getName(): string {
        return t('app.name');
    }

    /** 本地模型管理仅支持 OpenHarmony 平台 */
    override isAvailable(): boolean {
        return (process.platform as string) === 'openharmony';
    }

    /** 实验性应用：默认关闭，需在系统设置 → 开发与调试 → 实验性功能中手动开启 */
    override isExperimental(): boolean {
        return true;
    }

    /** 本地模型服务是否应处于可用状态：实验性应用开关与总开关都开启 */
    private isServiceActive(): boolean {
        return this.serviceEnabled && isModelCapsuleExperimentalEnabled();
    }

    async getSupportedEvents(): Promise<EventDecl[]> {
        return [
            { eventName: 'serviceStateChanged', eventDescription: '本地模型服务状态变化' },
            { eventName: 'modelsChanged', eventDescription: '本地模型列表或安装状态变化' },
            { eventName: 'installProgress', eventDescription: '模型安装/下载进度变化' }
        ];
    }

    /** 启动时异步预热 capsule serve，并在服务就绪后同步已安装模型到模型设置 */
    override async ensureLoaded(): Promise<void> {
        if (!this.isServiceActive()) return;
        this.preheatCapsuleServe();
    }

    /** 下载缺失的 capsule 运行组件、拉起 serve 并把已安装模型同步到模型设置 */
    private preheatCapsuleServe(): void {
        void this.capsule
            .ensureReady()
            .then(() => this.syncProviderModelsFromServer())
            .catch((error) => {
                logger.warn(`[modelcapsule] capsule serve failed to start: ${toErrorMessage(error)}`);
            });
    }

    override async beforeExit(): Promise<void> {
        try {
            unregisterModelCapsuleProvider();
        } catch {
            /* best-effort cleanup */
        }
        await this.capsule.stop();
    }

    getServiceState(): CapsuleServiceState {
        return this.capsule.getState();
    }

    /** 本地模型服务系统总开关状态（持久化在应用数据目录中） */
    getServiceEnabled(): boolean {
        return this.serviceEnabled;
    }

    /**
     * 切换本地模型服务系统总开关：持久化状态并立即生效。
     * 关闭时优雅停止 capsule serve 并禁止后续自动拉起；打开时重新拉起服务并同步模型供应商。
     * 实验性应用开关关闭时只持久化状态、不启动服务（重新开启实验性功能时再拉起）。
     */
    async setServiceEnabled(enabled: unknown): Promise<ModelCapsuleServiceSwitchResult> {
        if (typeof enabled !== 'boolean') {
            throw new Error(t('error.invalidServiceSwitch'));
        }
        this.writeServiceEnabled(enabled);
        this.serviceEnabled = enabled;
        if (!enabled) {
            await this.teardownLocalModels();
            return { enabled: false, state: this.capsule.getState() };
        }
        if (!isModelCapsuleExperimentalEnabled()) {
            return { enabled: true, state: this.capsule.getState() };
        }
        try {
            await this.capsule.ensureReady();
            await this.syncProviderModelsFromServer();
        } catch (error) {
            logger.warn(`[modelcapsule] start service after enabling switch failed: ${toErrorMessage(error)}`);
        }
        return { enabled: true, state: this.capsule.getState() };
    }

    /**
     * 实验性应用开关切换时立即生效：关闭时停服、注销供应商并清掉设置里的本地模型；
     * 开启时按启动流程重新注册供应商并预热服务。总开关状态不受影响（持久化保留）。
     */
    async applyExperimentalSwitchChange(): Promise<void> {
        const enabled = isModelCapsuleExperimentalEnabled();
        if (enabled === this.experimentalEnabled) return;
        this.experimentalEnabled = enabled;
        if (!enabled) {
            await this.teardownLocalModels();
            return;
        }
        if (!this.serviceEnabled) return;
        try {
            registerModelCapsuleProvider();
        } catch (error) {
            logger.warn(`[modelcapsule] register model provider failed: ${toErrorMessage(error)}`);
        }
        this.preheatCapsuleServe();
    }

    /** 停止 capsule serve、注销模型供应商并清掉设置中的本地模型（总开关与实验性开关关闭共用） */
    private async teardownLocalModels(): Promise<void> {
        try {
            await this.capsule.stop();
        } catch (error) {
            // 停服失败不阻断清理：注销供应商与清设置是纯内存操作，
            // 跳过它们会让模型选择器残留已不可用的本地模型
            logger.warn(`[modelcapsule] stop capsule serve failed: ${toErrorMessage(error)}`);
        }
        // capsule.stop() 等待期间开关可能又被打开：迟到的清理不得把刚恢复的注册拆掉
        if (this.isServiceActive()) return;
        const oldSettings = Setting.getInstance().getData();
        this.clearProviderSettingsIfNeeded();
        try {
            unregisterModelCapsuleProvider();
        } catch (error) {
            logger.warn(`[modelcapsule] unregister model provider failed: ${toErrorMessage(error)}`);
        }
        if (modelSettingsSignature(oldSettings) !== modelSettingsSignature(Setting.getInstance().getData())) {
            void this.enqueueModelSettingsSideEffects(oldSettings);
        }
    }

    /** 本地 OpenAI 兼容服务地址与固定 API Key，供应用界面展示给用户 */
    getApiInfo(): ModelCapsuleApiInfo {
        return {
            baseUrl: this.capsule.getOpenAiBaseUrl(),
            apiKey: this.capsule.apiKey
        };
    }

    /**
     * 本地模型服务运行统计（状态卡片数据源）：
     * 来自 capsule `/manage/capsule/stats` 的实时模型状态与累计用量。
     * 服务未就绪/请求失败时返回零值兜底，不阻塞界面。
     * 实验性功能或总开关关闭时同样按未启用兜底，不访问 capsule 统计接口。
     */
    async getServiceStats(): Promise<ModelCapsuleServiceStats> {
        const serviceActive = this.isServiceActive();
        const state = this.capsule.getState();
        const toNumber = (value: unknown): number => {
            const n = typeof value === 'number' ? value : Number(value);
            return Number.isFinite(n) && n >= 0 ? n : 0;
        };
        const toUsage = (usage: CapsuleServiceUsage | undefined): ModelCapsuleUsageStats => {
            const source = usage ?? {};
            const hourlyRaw = Array.isArray(source.hourly) ? source.hourly : [];
            const promptTokens = toNumber(source.prompt_tokens);
            const completionTokens = toNumber(source.completion_tokens);
            return {
                requestsTotal: toNumber(source.requests_total),
                failuresTotal: toNumber(source.failures_total),
                promptTokens,
                completionTokens,
                totalTokens: toNumber(source.total_tokens) || promptTokens + completionTokens,
                prefillMs: toNumber(source.prefill_ms),
                decodeMs: toNumber(source.decode_ms),
                timedRequests: toNumber(source.timed_requests),
                timedPromptTokens: toNumber(source.timed_prompt_tokens),
                timedCompletionTokens: toNumber(source.timed_completion_tokens),
                hourly: hourlyRaw
                    .map((item) => {
                        const entry = (item ?? {}) as { hour_start?: unknown; requests?: unknown };
                        return {
                            // capsule 的 hour_start 是 Unix 秒，这里统一成毫秒供渲染层按本地时间展示
                            hourStart: toNumber(entry.hour_start) * 1000,
                            requests: toNumber(entry.requests)
                        };
                    })
                    .filter((item) => item.hourStart > 0)
            };
        };
        const base: ModelCapsuleServiceStats = {
            serviceEnabled: serviceActive,
            status: serviceActive ? state.status : 'idle',
            uptimeSeconds: 0,
            runningModels: 0,
            models: [],
            ...toUsage(undefined)
        };
        if (!serviceActive || state.status !== 'ready') return base;
        try {
            const stats = await this.capsule.getServiceStats();
            const rawModels = Array.isArray(stats?.models) ? (stats.models as CapsuleModelStats[]) : [];
            const models: ModelCapsuleModelStats[] = rawModels
                .map((raw) => {
                    const entry = raw && typeof raw === 'object' ? raw : {};
                    const id = typeof entry.id === 'string' ? entry.id : String(entry.id ?? '');
                    return {
                        ...toUsage(entry.usage),
                        id,
                        type: typeof entry.type === 'string' ? entry.type : '',
                        state: typeof entry.state === 'string' ? entry.state : '',
                        failure: typeof entry.failure === 'string' ? entry.failure : '',
                        rssMb: toNumber(entry.rss_mb),
                        uptimeSeconds: toNumber(entry.uptime_s),
                        inflight: toNumber(entry.inflight),
                        queued: toNumber(entry.queued),
                        running: entry.state === 'running'
                    };
                })
                .filter((model) => model.id.length > 0);
            return {
                ...base,
                uptimeSeconds: toNumber(stats?.uptime_s),
                ...toUsage(stats?.usage),
                runningModels: models.filter((model) => model.running).length,
                models
            };
        } catch (error) {
            logger.warn(`[modelcapsule] fetch service stats failed: ${toErrorMessage(error)}`);
            return base;
        }
    }

    /** 重置 capsule 服务端累计统计（清空用量、曲线与耗时） */
    async resetServiceStats(): Promise<void> {
        this.assertServiceEnabled();
        await this.capsule.resetServiceStats();
    }

    /** 手动重试启动本地模型服务 */
    async startService(): Promise<CapsuleServiceState> {
        this.assertServiceEnabled();
        try {
            await this.capsule.ensureReady();
            await this.syncProviderModelsFromServer();
            return this.capsule.getState();
        } catch (error) {
            throw new Error(toErrorMessage(error));
        }
    }

    /** 合并仓库支持列表与本机已安装列表，供卡片界面渲染 */
    async listModels(): Promise<ModelCapsuleListResult> {
        this.assertServiceEnabled();
        return await this.loadModelCapsules();
    }

    /** 安装模型（流式进度通过 installProgress 事件推送到渲染层） */
    async installModel(id: unknown): Promise<CapsuleInstallEvent> {
        this.assertServiceEnabled();
        const modelId = normalizeModelId(id);
        if (this.installing.has(modelId)) {
            throw new Error(t('error.installing'));
        }
        await this.capsule.ensureReady();
        if (this.installing.has(modelId)) {
            throw new Error(t('error.installing'));
        }
        this.installing.add(modelId);
        try {
            const result = await this.capsule.install(modelId, (event) => {
                this.sendEventToSubscribers('installProgress', event);
            });
            await this.syncProviderModelsFromServer();
            this.sendEventToSubscribers('modelsChanged');
            return result;
        } finally {
            this.installing.delete(modelId);
        }
    }

    /** 升级已安装模型（流式进度通过 installProgress 事件推送到渲染层） */
    async upgradeModel(id: unknown): Promise<CapsuleInstallEvent> {
        this.assertServiceEnabled();
        const modelId = normalizeModelId(id);
        if (this.upgrading.has(modelId)) {
            throw new Error(t('error.upgrading'));
        }
        await this.capsule.ensureReady();
        if (this.upgrading.has(modelId)) {
            throw new Error(t('error.upgrading'));
        }
        this.upgrading.add(modelId);
        try {
            const result = await this.capsule.upgrade(modelId, (event) => {
                this.sendEventToSubscribers('installProgress', event);
            });
            await this.syncProviderModelsFromServer();
            this.sendEventToSubscribers('modelsChanged');
            return result;
        } finally {
            this.upgrading.delete(modelId);
        }
    }

    /** 卸载模型 */
    async uninstallModel(id: unknown): Promise<{ id?: string; status?: string; version?: string }> {
        this.assertServiceEnabled();
        const modelId = normalizeModelId(id);
        if (this.uninstalling.has(modelId)) {
            throw new Error(t('error.uninstalling'));
        }
        await this.capsule.ensureReady();
        if (this.uninstalling.has(modelId)) {
            throw new Error(t('error.uninstalling'));
        }
        this.uninstalling.add(modelId);
        try {
            const result = await this.capsule.uninstall(modelId);
            await this.syncProviderModelsFromServer();
            this.sendEventToSubscribers('modelsChanged');
            return result;
        } finally {
            this.uninstalling.delete(modelId);
        }
    }

    /**
     * 把已安装的对话/嵌入模型一键设为系统默认模型：
     * 对话模型写 default_model，嵌入模型写 default_embedding_model。
     */
    async setDefaultModel(id: unknown): Promise<ModelCapsuleListResult> {
        this.assertServiceEnabled();
        const modelId = normalizeModelId(id);
        await this.capsule.ensureReady();
        const installed = await this.capsule.listInstalled();
        const item = installed.find((candidate) => candidate.id === modelId);
        if (!item) {
            throw new Error(t('error.modelNotInstalled', { id: modelId }));
        }
        const kind = capsuleModelKind(item.type);
        if (!kind) {
            throw new Error(t('error.defaultModelUnsupported', { id: modelId }));
        }
        const oldSettings = Setting.getInstance().getData();
        // 先确保模型设置里已有该模型别名，否则更新默认模型时会被规范化清空
        syncModelCapsuleProvider(installed);
        const alias = modelCapsuleSettingAlias(modelId);
        const field = capsuleDefaultModelField(kind);
        Setting.getInstance().updateAndSave((draft) => {
            if (field === 'default_embedding_model') {
                draft.default_embedding_model = alias;
            } else {
                draft.default_model = alias;
            }
        });
        // 与设置面板保存走同一套生效链路：清理适配器缓存、把新设置同步给 worker
        // （worker 内默认嵌入模型/供应商配置才会更新），并通知 filemgr 切换索引模式。
        // 这些副作用可能包含昂贵的 probe/扫描切换（filemgr 的 worker 调用无超时）：
        // 配置已经落盘，不阻塞“设为默认”的结果返回，后台继续同步，避免界面一直停在“设置中…”。
        void this.enqueueModelSettingsSideEffects(oldSettings);
        const result = await this.loadModelCapsules();
        this.sendEventToSubscribers('modelsChanged');
        return result;
    }

    private async loadModelCapsules(): Promise<ModelCapsuleListResult> {
        await this.capsule.ensureReady();
        const installed = await this.capsule.listInstalled();
        await this.syncProviderModels(installed);
        const warnings: string[] = [];
        let catalog: Awaited<ReturnType<CapsuleServer['search']>> = [];
        try {
            catalog = await this.capsule.search('');
        } catch (error) {
            // 模型仓库不可用时仍展示本机已安装模型
            warnings.push(toErrorMessage(error));
        }
        const cards = this.decorateModelCards(mergeModelCapsules(catalog, installed));
        return { models: cards, warnings };
    }

    private decorateModelCards(cards: ModelCapsuleCard[]): ModelCapsuleCardView[] {
        const data = Setting.getInstance().getData();
        return cards.map((card) => {
            const kind = capsuleModelKind(card.type);
            if (!kind) return card;
            const alias = modelCapsuleSettingAlias(card.id);
            const field = capsuleDefaultModelField(kind);
            return {
                ...card,
                modelType: kind,
                modelAlias: alias,
                isDefault: card.installed && data[field] === alias
            };
        });
    }

    private async syncProviderModelsFromServer(): Promise<void> {
        if (!this.isAvailable()) return;
        const installed = await this.capsule.listInstalled();
        await this.syncProviderModels(installed);
    }

    /** 同步模型供应商设置；设置内容确有变化时触发设置的生效副作用 */
    private async syncProviderModels(installed: Awaited<ReturnType<CapsuleServer['listInstalled']>>): Promise<void> {
        // 入口再校验一次：上个 await 期间实验性/总开关可能刚被关闭，
        // 此时迟到的同步不得重建供应商（关闭流程已注销并清理）
        if (!this.isAvailable() || !this.isServiceActive()) return;
        const oldSettings = Setting.getInstance().getData();
        const before = modelSettingsSignature(oldSettings);
        try {
            syncModelCapsuleProvider(installed);
        } catch (error) {
            logger.warn(`[modelcapsule] sync model provider failed: ${toErrorMessage(error)}`);
            return;
        }
        if (before === modelSettingsSignature(Setting.getInstance().getData())) return;
        await this.enqueueModelSettingsSideEffects(oldSettings);
    }

    /**
     * 把设置生效副作用排进串行队列：连续操作（如快速连续「设为默认」）时，
     * 后一条副作用要等前一条跑完，避免 worker/filemgr 收到乱序的配置。
     * 返回的 Promise 不会 reject，失败只记录日志。
     */
    private enqueueModelSettingsSideEffects(oldSettings: ReturnType<Setting['getData']>): Promise<void> {
        const run = this.sideEffectChain
            .then(() => this.applyModelSettingsSideEffects(oldSettings))
            .catch((error) => {
                logger.warn(`[modelcapsule] apply setting side effects failed: ${toErrorMessage(error)}`);
            });
        this.sideEffectChain = run;
        return run;
    }

    private async applyModelSettingsSideEffects(oldSettings: ReturnType<Setting['getData']>): Promise<void> {
        await runSettingSideEffects(
            [
                { label: 'llm-adapter-cache', run: () => LLM.clearAdapterCache() },
                {
                    label: 'worker-settings-sync',
                    run: () => notifyWorkerSettingUpdate(Setting.getInstance().getData())
                },
                {
                    label: 'filemgr-embedding-config',
                    run: () => notifyFileMgrEmbeddingConfigChanged(oldSettings, Setting.getInstance().getData())
                }
            ],
            (label, message) => logger.warn(`[modelcapsule] setting side effect ${label} failed: ${message}`)
        );
    }
}
