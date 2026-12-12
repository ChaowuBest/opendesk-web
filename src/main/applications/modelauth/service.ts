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

import type {
    PluginAuthAccount,
    PluginAuthLoginFlow,
    PluginAuthLoginState,
    PluginAuthModel,
    PluginAuthProviderStatus,
    PluginCommercialModelProvider,
    PluginDisplayName
} from '../../../../packages/plugin-sdk/src/index.js';
import { resolvePluginDisplayName } from '../../../../packages/plugin-sdk/src/index.js';
import { getLocale } from '../../../locale/index.js';
import { logger } from '../../utils/logger.js';
import { isCommercialModelProvider, modelAuthRegistry, type ModelAuthRecord } from './registry.js';

export interface ModelAuthProviderMethodView {
    id: string;
    type: 'browser' | 'device-code';
    displayName: string;
}

export interface ModelAuthProviderView {
    id: string;
    displayName: string;
    protocol: 'openai' | 'anthropic';
    baseUrl: string;
    models: readonly PluginAuthModel[];
    /** 是否提供账号登录能力 */
    commercial: boolean;
    iconUrl?: string;
    methods: readonly ModelAuthProviderMethodView[];
    status: PluginAuthProviderStatus;
}

export interface ModelAuthLoginStartResult {
    flowId: string;
    state: PluginAuthLoginState;
}

interface ActiveLoginFlow {
    id: string;
    providerId: string;
    flow: PluginAuthLoginFlow;
}

function normalizeUrl(value: unknown): string | undefined {
    if (typeof value !== 'string' || !value.trim()) return undefined;
    try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : undefined;
    } catch {
        return undefined;
    }
}

function normalizeLoginState(value: unknown): PluginAuthLoginState {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('model_auth.login_state_invalid');
    }
    const state = value as Record<string, unknown>;
    switch (state.status) {
        case 'ready':
            return { status: 'ready' };
        case 'waiting':
            return {
                status: 'waiting',
                ...(state.message ? { message: state.message as PluginDisplayName } : {})
            };
        case 'opening-browser': {
            const url = normalizeUrl(state.url);
            if (!url) throw new Error('model_auth.login_state_invalid');
            return { status: 'opening-browser', url };
        }
        case 'device-code': {
            const code = typeof state.code === 'string' ? state.code.trim() : '';
            const verificationUrl = normalizeUrl(state.verificationUrl);
            if (!code || !verificationUrl) throw new Error('model_auth.login_state_invalid');
            return { status: 'device-code', code, verificationUrl };
        }
        case 'completed':
            return {
                status: 'completed',
                ...(state.account && typeof state.account === 'object'
                    ? { account: state.account as PluginAuthAccount }
                    : {})
            };
        case 'failed': {
            const errorCode = typeof state.errorCode === 'string' ? state.errorCode.trim() : '';
            if (!errorCode) throw new Error('model_auth.login_state_invalid');
            return { status: 'failed', errorCode };
        }
        default:
            throw new Error('model_auth.login_state_invalid');
    }
}

function isTerminalState(state: PluginAuthLoginState): boolean {
    return state.status === 'completed' || state.status === 'failed';
}

function requireRecord(providerId: string): ModelAuthRecord {
    const record = modelAuthRegistry.get(providerId);
    if (!record) throw new Error(`model_auth.provider_not_found:${providerId}`);
    return record;
}

export class ModelAuthService {
    private readonly flows = new Map<string, ActiveLoginFlow>();
    private nextFlowId = 0;

    async listProviders(): Promise<ModelAuthProviderView[]> {
        const locale = getLocale();
        return Promise.all(
            modelAuthRegistry.list().map(async (record) => {
                const provider = record.provider;
                const commercial = isCommercialModelProvider(provider);
                const iconUrl = commercial ? await this.getIconUrl(provider) : undefined;
                return {
                    id: provider.id,
                    displayName: resolvePluginDisplayName(provider.displayName, locale) ?? provider.id,
                    protocol: provider.protocol,
                    baseUrl: provider.baseUrl,
                    models: record.models,
                    commercial,
                    ...(iconUrl ? { iconUrl } : {}),
                    methods: commercial
                        ? provider.loginMethods.map((method) => ({
                              id: method.id,
                              type: method.type,
                              displayName: resolvePluginDisplayName(method.displayName, locale) ?? method.id
                          }))
                        : [],
                    status: commercial ? await this.getStatus(provider) : { loggedIn: true }
                };
            })
        );
    }

    async startLogin(providerId: string, methodId: string): Promise<ModelAuthLoginStartResult> {
        const record = requireRecord(providerId);
        const provider = record.provider;
        if (!isCommercialModelProvider(provider)) {
            throw new Error(`model_auth.provider_not_commercial:${providerId}`);
        }
        const method = provider.loginMethods.find((candidate) => candidate.id === methodId);
        if (!method) throw new Error(`model_auth.login_method_not_found:${methodId}`);

        this.cancelAllFlows();
        const flow = await provider.createLoginFlow(methodId);
        const flowId = `model-auth-flow-${++this.nextFlowId}`;
        this.flows.set(flowId, { id: flowId, providerId, flow });
        try {
            const state = normalizeLoginState(flow.start ? await flow.start() : flow.getState());
            this.dropTerminalFlow(flowId, state);
            return { flowId, state };
        } catch (error) {
            this.flows.delete(flowId);
            try {
                await flow.cancel();
            } catch {
                // 登录启动失败时保留原始错误
            }
            throw error;
        }
    }

    async pollLogin(flowId: string): Promise<PluginAuthLoginState> {
        const active = this.requireFlow(flowId);
        if (!active.flow.poll) throw new Error('model_auth.login_flow_not_pollable');
        const state = normalizeLoginState(await active.flow.poll());
        this.dropTerminalFlow(flowId, state);
        if (state.status === 'completed') {
            await this.refreshModels(active.providerId).catch((error) => {
                logger.warn(`Model auth model refresh failed: ${active.providerId}`, error);
            });
        }
        return state;
    }

    async cancelLogin(flowId: string): Promise<void> {
        const active = this.requireFlow(flowId);
        this.flows.delete(flowId);
        await active.flow.cancel();
    }

    async logout(providerId: string): Promise<void> {
        const record = requireRecord(providerId);
        if (!isCommercialModelProvider(record.provider)) {
            throw new Error(`model_auth.provider_not_commercial:${providerId}`);
        }
        this.cancelAllFlows();
        await record.provider.logout();
        // 登出后清空该 provider 同步到设置的模型，避免模型选择器继续列出已失效的 OAuth 模型。
        // provider 记录保留：设置页仍显示「未登录」，重新登录后会重新同步模型。
        modelAuthRegistry.updateModels(providerId, []);
    }

    async refreshModels(providerId: string): Promise<readonly PluginAuthModel[] | undefined> {
        const record = requireRecord(providerId);
        if (!isCommercialModelProvider(record.provider) || !record.provider.listModels) return undefined;
        const models = await record.provider.listModels();
        modelAuthRegistry.updateModels(providerId, models);
        return models;
    }

    private async getStatus(provider: PluginCommercialModelProvider): Promise<PluginAuthProviderStatus> {
        try {
            return await provider.getStatus();
        } catch {
            return { loggedIn: false };
        }
    }

    private async getIconUrl(provider: PluginCommercialModelProvider): Promise<string | undefined> {
        if (!provider.getIconUrl) return undefined;
        try {
            const value = await provider.getIconUrl();
            return typeof value === 'string' && value.trim() ? value.trim() : undefined;
        } catch {
            return undefined;
        }
    }

    private requireFlow(flowId: string): ActiveLoginFlow {
        const active = this.flows.get(flowId);
        if (!active) throw new Error('model_auth.login_flow_not_found');
        return active;
    }

    private dropTerminalFlow(flowId: string, state: PluginAuthLoginState): void {
        if (isTerminalState(state)) this.flows.delete(flowId);
    }

    private cancelAllFlows(): void {
        for (const active of this.flows.values()) {
            void active.flow.cancel().catch(() => undefined);
        }
        this.flows.clear();
    }
}

export const modelAuthService = new ModelAuthService();
