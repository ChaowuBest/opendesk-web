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

import { getFeatureManager } from '../../common/features/manager.js';
import { t } from '../../locale/index.js';
import type { ChannelEvent, ChannelHandler, ServerChannel } from '../../utils/channel.js';
import { ApplicationRegistry } from '../applications/registry.js';
import { logger } from '../utils/logger.js';

type ChannelInvokeHandler = (event: ChannelEvent, ...args: any[]) => unknown | Promise<unknown>;

/**
 * ipcMain.handle 的 methodName 参数来自 IPC（类型为 any），而 BaseApplication 没有索引签名，
 * 无法用动态方法名直接索引。这里显式声明动态方法视图，
 * 仅用于类型层面的跨边界访问，运行时仍是同一个 application 实例。
 */
type ApplicationDynamicMethod = ((...args: unknown[]) => unknown) | undefined;
type ApplicationDynamicMemberTable = Record<string, ApplicationDynamicMethod>;

function formatIpcError(error: unknown): string {
    const issues = (error as { issues?: Array<{ message?: string }> })?.issues;
    if (Array.isArray(issues) && issues.length > 0) {
        return (
            issues
                .map((issue) => issue.message)
                .filter(Boolean)
                .join('；') || '操作失败'
        );
    }
    if (error instanceof Error) {
        return error.message;
    }
    return String(error);
}

export interface ApplicationRegistryHandlerOptions {
    ensureFullyLoaded?: (forTaskView?: boolean) => Promise<void>;
    ensureApplicationLoaded?: (bundleName: string) => Promise<void>;
}

/**
 * 注册可在 Electron 与 Web 之间复用的 ApplicationRegistry 通道处理器。
 */
export function registerSharedApplicationRegistryHandlers(
    channel: ServerChannel,
    handlerOptions?: ApplicationRegistryHandlerOptions
): () => void {
    const ensureFullyLoaded =
        handlerOptions?.ensureFullyLoaded ??
        ((forTaskView?: boolean) =>
            forTaskView ? ApplicationRegistry.waitForTaskViewResources() : ApplicationRegistry.ensureFullyLoaded());
    const ensureApplicationLoaded =
        handlerOptions?.ensureApplicationLoaded ??
        ((bundleName: string) => ApplicationRegistry.ensureApplicationLoaded(bundleName));

    const registeredChannels: string[] = [];
    const register = (name: string, handler: ChannelInvokeHandler) => {
        channel.handle(name, handler as ChannelHandler);
        registeredChannels.push(name);
    };

    const unsubscribeAppList = ApplicationRegistry.onApplicationListChanged(() => {
        channel.broadcast('applicationRegistry:changed', ApplicationRegistry.getApplicationMenuList());
    });

    register('applicationRegistry:getApplicationList', async (_event) => {
        return { status: 'ok', data: ApplicationRegistry.getApplicationMenuList() };
    });
    register('applicationRegistry:ensureFullyLoaded', async (_event, forTaskView: unknown) => {
        try {
            await ensureFullyLoaded(forTaskView === true);
            return { status: 'ok' };
        } catch (error) {
            return { status: 'error', message: formatIpcError(error) };
        }
    });
    register('applicationRegistry:ensureApplicationLoaded', async (_event, bundleName) => {
        try {
            // 被插件禁用的应用拒绝加载，防止渲染进程旁路打开（列表已隐藏其图标）
            if (getFeatureManager().isApplicationDisabled(bundleName)) {
                return { status: 'error', message: t('feature.application.disabled', { bundleName }) };
            }
            await ensureApplicationLoaded(bundleName);
            return { status: 'ok' };
        } catch (error) {
            return { status: 'error', message: formatIpcError(error) };
        }
    });
    register('applicationRegistry:getApplicationGUIConfig', async (_event, bundleName) => {
        const config = ApplicationRegistry.getApplicationGUIConfig(bundleName);
        if (!config) {
            return { status: 'error', message: `application ${bundleName} not found` };
        }
        return { status: 'ok', data: config };
    });
    register('applicationRegistry:call', async (_event, bundleName, methodName, ...args) => {
        return ApplicationRegistry.callWorker(bundleName, methodName, ...args);
    });
    register('applicationRegistry:callMainWorld', async (_event, bundleName, methodName, ...args) => {
        const application = ApplicationRegistry.getApplication(bundleName);
        if (getFeatureManager().isApplicationDisabled(bundleName)) {
            return { status: 'error', message: t('feature.application.disabled', { bundleName }) };
        }
        if (application === undefined) {
            return { status: 'error', message: `application ${bundleName} not found` };
        }
        const method = (application as unknown as ApplicationDynamicMemberTable)[methodName];
        if (typeof method !== 'function') {
            return {
                status: 'error',
                message: `method ${methodName} not found in application ${bundleName}`
            };
        }
        try {
            // 与原 `application[methodName](...args)` 一致：this 仍绑定到 application 实例
            return { status: 'ok', data: await method.apply(application, args) };
        } catch (error) {
            const message = formatIpcError(error);
            logger.warn(`applicationRegistry:callMainWorld ${bundleName}.${methodName} failed: ${message}`);
            return { status: 'error', message };
        }
    });

    return () => {
        unsubscribeAppList();
        for (const name of registeredChannels) {
            channel.removeHandler(name);
        }
    };
}
