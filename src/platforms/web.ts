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

import { BaseTaskManagerUpdateSubscriber, BaseTaskUpdateSubscriber } from '../main/aikernel/states/tasks.js';
import type { TaskState, TaskUpdateChunk } from '../main/aikernel/states/tasks.js';
import { serializeTaskUpdateForRender } from '../main/aikernel/task/update-render.js';
import type { AskUserProvider, ExitPlanModeProvider } from '../main/aikernel/interaction/contracts.js';
import { createInteractionToolset } from '../main/aikernel/interaction/tools.js';
import type { InteractiveToolset } from '../main/aikernel/tool.js';
import type { PermissionPromptProvider } from '../main/aikernel/security/permission.js';
import { Setting } from '../main/utils/setting.js';
import { isHostInNoProxyList } from '../main/utils/proxy.js';
import { MobileAccessApplication } from '../main/applications/mobileaccess/app.js';
import { getWebApplicationClasses } from './applications.js';
import { AbstractPlatform, type PlatformFetchOptions, type PlatformNetworkConfig } from './base.js';
import { fetchWithResolvedProxy } from './proxy-fetch.js';
import type { ServerChannel } from '../utils/channel.js';

export interface WebTaskEventPublisher {
    publish(eventName: string, payload: unknown): void;
    isAvailable?(): boolean;
}

export function createWebChannelEventPublisher(channel: ServerChannel, senderId?: string): WebTaskEventPublisher {
    return {
        publish(eventName: string, payload: unknown): void {
            if (senderId !== undefined) {
                channel.sendTo(senderId, eventName, payload);
                return;
            }
            channel.broadcast(eventName, payload);
        }
    };
}

export interface WebPlatformOptions {
    getEffectiveWorkspace(): string;
    permissionPromptProvider: PermissionPromptProvider;
    askUserProvider: AskUserProvider;
    exitPlanModeProvider?: ExitPlanModeProvider;
    createTaskInteractionProviders?: (taskId: string) => {
        askUserProvider: AskUserProvider;
        exitPlanModeProvider?: ExitPlanModeProvider;
    };
    getNetworkConfig?(): PlatformNetworkConfig;
    getWorkerPath?(): string;
}

export class WebTaskUpdateSubscriber extends BaseTaskUpdateSubscriber {
    constructor(private readonly publisher: WebTaskEventPublisher) {
        super();
        this.wantsHtmlRender = true;
        this.supportsReplaceDelta = true;
    }

    isAvailable(): boolean {
        return this.publisher.isAvailable?.() ?? true;
    }

    send(chunkUpdate: TaskUpdateChunk, sequence?: number): void {
        if (!this.isAvailable()) return;
        this.publisher.publish(`taskManager:taskUpdate:${this.subscription_id}`, {
            ...serializeTaskUpdateForRender(chunkUpdate),
            task_update_sequence: sequence
        });
    }
}

export class WebTaskManagerUpdateSubscriber extends BaseTaskManagerUpdateSubscriber {
    constructor(private readonly publisher: WebTaskEventPublisher) {
        super();
    }

    isAvailable(): boolean {
        return this.publisher.isAvailable?.() ?? true;
    }

    send(taskList: object[]): void {
        if (!this.isAvailable()) return;
        this.publisher.publish('taskManager:taskListUpdate', taskList);
    }
}

export class WebPlatform extends AbstractPlatform {
    constructor(private readonly options: WebPlatformOptions) {
        super();
    }

    getName(): string {
        return 'web';
    }

    getEffectiveWorkspace(): string {
        return this.options.getEffectiveWorkspace();
    }

    getNetworkConfig(): PlatformNetworkConfig {
        if (this.options.getNetworkConfig) {
            return this.options.getNetworkConfig();
        }

        const networkConfig = Setting.getInstance().getData().network_config;
        return {
            no_ssl: networkConfig.no_ssl,
            use_proxy: networkConfig.use_proxy,
            custom_proxy_addr: networkConfig.custom_proxy_addr,
            no_proxy: networkConfig.no_proxy
        };
    }

    getApplicationClasses() {
        return [...getWebApplicationClasses(), MobileAccessApplication];
    }

    async fetch(input: string | URL, init?: RequestInit, options?: PlatformFetchOptions): Promise<Response> {
        const url = input instanceof URL ? input : new URL(input);
        const networkConfig = this.getNetworkConfig();
        const forceEnvironmentProxy = !!options?.forceEnvironmentProxy && !options.bypassProxy;
        const noProxy = isHostInNoProxyList(url.hostname, url.port, networkConfig.no_proxy);
        const bypassProxy =
            !!options?.bypassProxy ||
            noProxy ||
            (!forceEnvironmentProxy && networkConfig.use_proxy === 'none') ||
            (!forceEnvironmentProxy &&
                networkConfig.use_proxy === 'custom' &&
                networkConfig.custom_proxy_addr.trim().length === 0);
        const useCustomProxy = !bypassProxy && !forceEnvironmentProxy && networkConfig.use_proxy === 'custom';

        return fetchWithResolvedProxy(url, init, {
            proxyUrl: useCustomProxy ? networkConfig.custom_proxy_addr.trim() : null,
            useEnvironmentProxy: !bypassProxy && (forceEnvironmentProxy || networkConfig.use_proxy === 'system'),
            bypassProxy,
            skipTlsVerification: networkConfig.no_ssl || options?.skipTlsVerification
        });
    }

    async initPlatformHarness(task: TaskState): Promise<void> {
        task.harnessContext.permissionPrompt = this.options.permissionPromptProvider;
        task.interactionToolset = this.createInteractionToolset(task);
    }

    createInteractionToolset(task: TaskState): InteractiveToolset {
        if (this.options.createTaskInteractionProviders) {
            const scoped = this.options.createTaskInteractionProviders(task.task_id);
            return createInteractionToolset(scoped.askUserProvider, scoped.exitPlanModeProvider);
        }
        return createInteractionToolset(this.options.askUserProvider, this.options.exitPlanModeProvider);
    }

    getWorkerPath(): string {
        return this.options.getWorkerPath?.() ?? super.getWorkerPath();
    }
}
