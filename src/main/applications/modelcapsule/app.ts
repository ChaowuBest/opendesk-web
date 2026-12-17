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
 * 仅 OpenHarmony 平台可用（isAvailable）。启动时确保 ~/.modelcapsule/capsule 存在
 * （缺失则下载）并拉起 `capsule serve`，渲染层通过主进程代理访问 capsule 的
 * `/manage` 与 `/v1/models` 接口。已安装的对话/嵌入模型会同步注册为 OpenDesk
 * 的模型供应商（modelcapsule），从而出现在模型设置中，并支持一键设为默认模型。
 */

import { isMainThread } from 'node:worker_threads';
import { BaseApplication, type EventDecl } from '../base.js';
import { t } from './locale/index.js';
import { logger } from '../../utils/logger.js';
import { Setting } from '../../utils/setting.js';
import { toErrorMessage } from '../../../common/utils/error.js';
import { runSettingSideEffects } from '../../utils/setting-side-effects.js';
import { LLM } from '../../aikernel/llm.js';
import { notifyWorkerSettingUpdate } from '../registry.js';
import { notifyFileMgrEmbeddingConfigChanged } from '../filemgr/embedding-config.js';
import {
    CapsuleServer,
    mergeModelCapsules,
    type CapsuleInstallEvent,
    type CapsuleServiceState,
    type ModelCapsuleCard
} from './capsule-server.js';
import {
    capsuleDefaultModelField,
    capsuleModelKind,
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

export class ModelCapsuleApplication extends BaseApplication {
    static bundleName: string = 'modelcapsule';

    private readonly capsule: CapsuleServer;
    private readonly installing = new Set<string>();
    private readonly uninstalling = new Set<string>();

    constructor() {
        super('modelcapsule');
        this.capsule = new CapsuleServer({
            onStateChange: (state) => {
                this.sendEventToSubscribers('serviceStateChanged', state);
            }
        });
        // 内置应用构造函数在 isAvailable 校验前执行、且 worker 线程也会实例化应用类：
        // 仅主进程且 OpenHarmony 平台才注册模型供应商，避免不可用平台/worker 产生设置副作用
        if (isMainThread && this.isAvailable()) {
            try {
                registerModelCapsuleProvider();
            } catch (error) {
                logger.warn(`[modelcapsule] register model provider failed: ${toErrorMessage(error)}`);
            }
        }
    }

    getName(): string {
        return t('app.name');
    }

    /** 本地模型管理仅支持 OpenHarmony 平台 */
    override isAvailable(): boolean {
        return (process.platform as string) === 'openharmony';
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

    /** 本地 OpenAI 兼容服务地址与固定 API Key，供应用界面展示给用户 */
    getApiInfo(): ModelCapsuleApiInfo {
        return {
            baseUrl: this.capsule.getOpenAiBaseUrl(),
            apiKey: this.capsule.apiKey
        };
    }

    /** 手动重试启动本地模型服务 */
    async startService(): Promise<CapsuleServiceState> {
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
        return await this.loadModelCapsules();
    }

    /** 安装模型（流式进度通过 installProgress 事件推送到渲染层） */
    async installModel(id: unknown): Promise<CapsuleInstallEvent> {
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

    /** 卸载模型 */
    async uninstallModel(id: unknown): Promise<{ id?: string; status?: string; version?: string }> {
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
        await this.applyModelSettingsSideEffects(oldSettings);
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
        if (!this.isAvailable()) return;
        const oldSettings = Setting.getInstance().getData();
        const before = modelSettingsSignature(oldSettings);
        try {
            syncModelCapsuleProvider(installed);
        } catch (error) {
            logger.warn(`[modelcapsule] sync model provider failed: ${toErrorMessage(error)}`);
            return;
        }
        if (before === modelSettingsSignature(Setting.getInstance().getData())) return;
        await this.applyModelSettingsSideEffects(oldSettings);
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
