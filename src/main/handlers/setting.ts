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

import path from 'node:path';
import Convert from 'ansi-to-html';
import { getFeatureManager } from '../../common/features/manager.js';
import { getLocale, getRuntimePreferredSystemLanguages } from '../../locale/index.js';
import { getLocalePackStore } from '../../locale/packs.js';
import { getPlatform } from '../../platforms/base.js';
import type { ChannelEvent, ChannelHandler, ServerChannel } from '../../utils/channel.js';
import { resolveModelReasoningEfforts } from '../aikernel/adapters/model-reasoning.js';
import { LLM } from '../aikernel/llm.js';
import { listGatewayListenHostOptions } from '../applications/devicemgr/common.js';
import { modelAuthService } from '../applications/modelauth/service.js';
import { initializePluginHost } from '../applications/pluginmgr/index.js';
import { getRendererSettings, getSettingsForSave } from '../applications/settings/renderer-snapshot.js';
import {
    completeAgentMigration,
    importQuickPassConfiguration,
    saveModelSettings,
    saveSettingObject
} from '../applications/settings/service.js';
import { scanSupportedShells } from '../applications/terminal/scan.js';
import { TelemetryOperation, TelemetryOperationRegistry } from '../telemetry/operation.js';
import { PROVIDER_TEMPLATES } from '../tui/components/config/providers.js';
import { submitFeedback } from '../utils/feedback.js';
import { getLogFilename, LogStream, logger, setDebugMode } from '../utils/logger.js';
import {
    lookupKnownContextSize,
    lookupKnownMaxOutputTokens,
    resolveModelVisionSupport
} from '../utils/model-context.js';
import { fetchModelUrl } from '../utils/model-network.js';
import { fetchProviderModelNames } from '../utils/provider-models.js';
import { QuickPassHelper } from '../utils/quickpass.js';
import { getLogDirectory, getTaskDirectory, isDebugLogEnabled, ModelInstance, Setting } from '../utils/setting.js';

declare const __BUILD_TIME__: string | undefined;
declare const __IS_DEV__: boolean | undefined;

type ChannelInvokeHandler = (event: ChannelEvent, ...args: any[]) => unknown | Promise<unknown>;

const converter = new Convert();

/**
 * 给发往 renderer 的设置对象补上解析后的语言。
 * loadSettingObject 与 setting:changed 广播共用，保证两处字段形状一致。
 */
const withResolvedLocale = (data: any) => ({
    ...data,
    resolved_locale: getLocale()
});

export function rendererSettingsSnapshot(data = Setting.getInstance().getData(), view?: 'stored') {
    const disabled = view !== 'stored' && getFeatureManager().isFeatureDisabled('experimental_features');
    return withResolvedLocale(getRendererSettings(data, disabled));
}

export interface SettingHandlerOptions {
    applyTheme?: () => unknown;
    getPreferredSystemLanguages?: () => readonly string[];
    syncDebugMode?: boolean;
}

export function registerSettingHandlers(channel: ServerChannel, handlerOptions?: SettingHandlerOptions): () => void {
    // 启动时按持久化配置同步调试日志级别（GUI 无 CLI 的 /debug 入口，靠设置项驱动）
    if (handlerOptions?.syncDebugMode !== false) {
        setDebugMode(isDebugLogEnabled());
    }

    const getPreferredSystemLanguages =
        handlerOptions?.getPreferredSystemLanguages ?? (() => [...(getRuntimePreferredSystemLanguages() ?? [])]);
    const applyTheme = handlerOptions?.applyTheme ?? (() => {});

    const registeredChannels: string[] = [];
    const register = (name: string, handler: ChannelInvokeHandler) => {
        channel.handle(name, handler as ChannelHandler);
        registeredChannels.push(name);
    };

    register('setting:loadSettingSchema', () => {
        try {
            return { status: 'ok', data: Setting.getSettingJSONSchema() };
        } catch (error: any) {
            logger.error(`error loading setting schema`, error);
            logger.error(error.stack);
            return { status: 'error', message: error.message };
        }
    });
    register('setting:listShells', () => scanSupportedShells());
    register('setting:loadSettingObject', (_event, view?: 'stored') => {
        return { status: 'ok', data: rendererSettingsSnapshot(Setting.getInstance().getData(), view) };
    });
    // 语言包快照（与激活语言解耦，按 tag 组织）：preload 启动时拉取，
    // 之后由 packsChanged 推送刷新。下发瘦身快照（仅生效语言 + 回退语言增量），
    // 每个窗口与子 frame 各持一份副本，全量快照会让内存与克隆耗时按语言数膨胀
    register('locale:getLocalePacks', () => {
        return { status: 'ok', data: getLocalePackStore().getSlimSnapshot(getLocale()) };
    });

    register('model:checkVisionSupport', (_event, models) => {
        if (!Array.isArray(models)) {
            return {};
        }
        const result: Record<string, boolean> = {};
        for (const m of models) {
            if (m.alias && m.model_name) {
                const vision = resolveModelVisionSupport(m);
                if (vision !== undefined) {
                    result[m.alias] = vision;
                }
                // 如果既无手动配置、内置表也查不到，默认悲观认为不支持视觉
            }
        }
        return result;
    });

    // 查询每个模型的可用推理档位（alias → 存储值列表，含 '' 默认项）
    register('model:checkReasoningEfforts', (_event, models) => {
        if (!Array.isArray(models)) {
            return {};
        }
        const providers = Setting.getInstance().getData().providers;
        const result: Record<string, string[]> = {};
        for (const m of models) {
            if (m.alias && m.model_name) {
                const provider = providers.find((item) => item.name === m.provider_name);
                result[m.alias] = resolveModelReasoningEfforts({
                    model_name: m.model_name,
                    base_url: provider?.base_url,
                    provider_type: provider?.provider_type
                });
            }
        }
        return result;
    });

    register('setting:saveSettingObject', async (_event, settingObject) => {
        const data = getSettingsForSave(settingObject, Setting.getInstance().getData());
        const result = await saveSettingObject(data, {
            getPreferredSystemLanguages,
            applyTheme
        });
        // setting:changed 广播由 Setting.afterSetDataCallbacks 统一负责（含 resolved_locale），
        // 这里不再重复广播，避免每个 renderer 窗口每次保存收到两遍。
        return result.status === 'ok' ? { ...result, data: rendererSettingsSnapshot(result.data) } : result;
    });
    register('setting:updateModelSettings', async (_event, change) => {
        const result = await saveModelSettings(change, { getPreferredSystemLanguages });
        return result.status === 'ok' ? { ...result, data: rendererSettingsSnapshot(result.data) } : result;
    });
    register('setting:completeAgentMigration', async (_event, input) => {
        const result = await completeAgentMigration(input);
        return result.status === 'ok' ? { ...result, data: { status: 'ok' as const } } : result;
    });
    register('quickpass:import', async (_event, quickpass) => {
        return importQuickPassConfiguration(quickpass, {
            getPreferredSystemLanguages
        });
    });
    register('quickpass:isQuickPass', (_event, text) => {
        try {
            return { status: 'ok', data: QuickPassHelper.isQuickPass(text) };
        } catch {
            return { status: 'ok', data: false };
        }
    });
    register('quickpass:exportBase', () => {
        try {
            const quickpass = QuickPassHelper.exportBaseConfig();
            return { status: 'ok', data: quickpass };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });
    register('quickpass:exportAll', () => {
        try {
            const quickpass = QuickPassHelper.exportAllConfig();
            return { status: 'ok', data: quickpass };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });
    register('setting:getProviderTemplates', () => {
        return { status: 'ok', data: PROVIDER_TEMPLATES };
    });
    register('setting:openExternal', async (_event, url: string) => {
        try {
            const parsed = new URL(String(url));
            if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
                throw new Error('invalid_protocol');
            }
            await getPlatform().openExternal(parsed.toString());
            return { status: 'ok' };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });
    register('modelauth:listProviders', async () => {
        try {
            await initializePluginHost();
            return { status: 'ok', data: await modelAuthService.listProviders() };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });
    register('modelauth:startLogin', async (_event, providerId: string, methodId: string) => {
        try {
            await initializePluginHost();
            return { status: 'ok', data: await modelAuthService.startLogin(providerId, methodId) };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });
    register('modelauth:pollLogin', async (_event, flowId: string) => {
        try {
            return { status: 'ok', data: await modelAuthService.pollLogin(flowId) };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });
    register('modelauth:cancelLogin', async (_event, flowId: string) => {
        try {
            await modelAuthService.cancelLogin(flowId);
            return { status: 'ok' };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });
    register('modelauth:logout', async (_event, providerId: string) => {
        try {
            await initializePluginHost();
            await modelAuthService.logout(providerId);
            return { status: 'ok' };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });
    register('setting:getGatewayHostOptions', () => {
        return { status: 'ok', data: listGatewayListenHostOptions() };
    });
    register(
        'setting:verifyModel',
        async (
            _event,
            { base_url, api_key, provider_type, model_name, model_type, custom_headers, no_proxy, no_ssl }
        ) => {
            try {
                const instance = new ModelInstance(
                    model_name,
                    base_url,
                    api_key,
                    !!no_proxy,
                    !!no_ssl,
                    '',
                    undefined,
                    undefined,
                    undefined,
                    false,
                    custom_headers,
                    provider_type,
                    model_type === 'embedding' ? 'embedding' : 'chat'
                );
                if (instance.getModelType() === 'embedding') {
                    await LLM.verifyEmbeddingModel(instance);
                } else {
                    await LLM.verifyModel(instance);
                }
                return { status: 'ok', data: true };
            } catch (error: any) {
                return { status: 'error', message: error.message || String(error) };
            }
        }
    );
    register('setting:fetchProviderModels', async (_event, { base_url, api_key, provider_type, no_proxy, no_ssl }) => {
        return TelemetryOperationRegistry.aroundOperation(new TelemetryOperation('llm.list_models'), async () => {
            try {
                const names = await fetchProviderModelNames(
                    { base_url, api_key, provider_type, no_proxy: !!no_proxy, no_ssl: !!no_ssl },
                    fetchModelUrl
                );
                return { status: 'ok', data: names };
            } catch (error: unknown) {
                const message =
                    error instanceof Error && /^MODEL_LIST_(HTTP_\d+|INVALID)$/.test(error.message)
                        ? error.message
                        : 'MODEL_LIST_FAILED';
                return { status: 'error', message };
            }
        });
    });
    register('setting:estimateContextSize', (_event, modelName: string) => {
        if (!modelName || typeof modelName !== 'string') return { status: 'ok', data: 0 };
        return { status: 'ok', data: lookupKnownContextSize(modelName) };
    });
    register('setting:estimateMaxOutputTokens', (_event, modelName: string) => {
        if (!modelName || typeof modelName !== 'string') return { status: 'ok', data: 0 };
        return { status: 'ok', data: lookupKnownMaxOutputTokens(modelName) };
    });
    register('setting:getBuildTime', () => {
        // Web 端通过 tsx 直接运行源码时不经过 electron-vite 宏替换，保留 typeof 兜底
        return {
            status: 'ok',
            data: {
                time: typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : '',
                dev: typeof __IS_DEV__ !== 'undefined' ? __IS_DEV__ : true
            }
        };
    });
    register('setting:getLogContent', () => {
        return { status: 'ok', data: converter.toHtml(LogStream.getStream().getContent()) };
    });
    register('setting:getLogEntries', (_event: any, options: any) => {
        return { status: 'ok', data: LogStream.getStream().getEntries(options || {}) };
    });
    // 用户反馈上报：在 main 侧读取日志/任务文件并经 Platform fetch 提交，
    // 以继承代理与 no_ssl 配置，同时规避 renderer file:// 跨源的 CORS 限制。
    register('feedback:submit', async (_event: any, submission: any) => {
        try {
            const result = await submitFeedback(
                {
                    type: submission?.type,
                    content: String(submission?.content ?? ''),
                    includeSystemLog: submission?.includeSystemLog === true,
                    includeTaskJson: submission?.includeTaskJson === true,
                    taskId: typeof submission?.taskId === 'string' ? submission.taskId : null
                },
                {
                    fetchImpl: (input, init) => getPlatform().fetch(input as string | URL, init),
                    resolveLogPath: () => path.join(getLogDirectory(), getLogFilename()),
                    resolveTaskPath: (taskId) => path.join(getTaskDirectory(), `${taskId}.json`),
                    onWarn: (message) => logger.warn(message),
                    onInfo: (message) => logger.info(message)
                }
            );
            return result.ok
                ? { status: 'ok', data: { id: result.id ?? null } }
                : { status: 'error', message: result.message };
        } catch (error: any) {
            logger.error('submitting feedback failed', error);
            return { status: 'error', message: error.message };
        }
    });

    return () => {
        for (const name of registeredChannels) {
            channel.removeHandler(name);
        }
    };
}
