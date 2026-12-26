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

import crypto from 'node:crypto';
import { getFeatureManager } from '../../../common/features/manager.js';
import { toErrorMessage } from '../../../common/utils/error.js';
import { t } from '../../../locale/index.js';
import type { ChannelEvent, ServerChannel } from '../../../utils/channel.js';
import { WebServerChannel } from '../../../utils/web-channel.js';
import { ApplicationRegistry } from '../../applications/registry.js';
import { logger } from '../../utils/logger.js';

type ApplicationDynamicStreamMethod = ((...args: unknown[]) => AsyncIterable<unknown>) | undefined;
type ApplicationDynamicStreamMemberTable = Record<string, ApplicationDynamicStreamMethod>;

interface WebApplicationSubscriber {
    isDestroyed(): boolean;
    send(channelName: string, ...args: unknown[]): void;
    markDestroyed(): void;
}

interface ClientSubscriptionState {
    subscriber: WebApplicationSubscriber;
    events: Map<string, number>;
    activeStreams: Set<string>;
    pendingTimers: Set<ReturnType<typeof setTimeout>>;
}

function subscriptionKey(bundleName: string, eventName: string): string {
    return `${bundleName}\0${eventName}`;
}

export function registerWebApplicationRegistryExtras(channel: ServerChannel): () => void {
    const clientStates = new Map<string, ClientSubscriptionState>();
    const registeredChannels: string[] = [];

    const register = (name: string, handler: Parameters<ServerChannel['handle']>[1]) => {
        channel.handle(name, handler);
        registeredChannels.push(name);
    };

    const getOrCreateClientState = (senderId: string): ClientSubscriptionState => {
        let state = clientStates.get(senderId);
        if (!state) {
            let destroyed = false;
            state = {
                subscriber: {
                    isDestroyed: () => destroyed,
                    send: (channelName: string, ...args: unknown[]) => {
                        if (destroyed) return;
                        channel.sendTo(senderId, channelName, ...args);
                    },
                    markDestroyed: () => {
                        destroyed = true;
                    }
                },
                events: new Map(),
                activeStreams: new Set(),
                pendingTimers: new Set()
            };
            clientStates.set(senderId, state);
        }
        return state;
    };

    const cleanupClient = (senderId: string): void => {
        const state = clientStates.get(senderId);
        if (!state) return;
        clientStates.delete(senderId);
        state.subscriber.markDestroyed();

        for (const timer of state.pendingTimers) {
            clearTimeout(timer);
        }
        state.pendingTimers.clear();

        for (const [key, count] of state.events.entries()) {
            const sepIndex = key.indexOf('\0');
            if (sepIndex <= 0) continue;
            const bundleName = key.slice(0, sepIndex);
            const eventName = key.slice(sepIndex + 1);
            const application = ApplicationRegistry.getApplication(bundleName);
            if (!application) continue;
            for (let i = 0; i < count; i++) {
                application.removeSubscriber(eventName, state.subscriber);
            }
        }
        state.events.clear();

        for (const requestId of state.activeStreams) {
            ApplicationRegistry.pendingStreamRequests.delete(requestId);
        }
        state.activeStreams.clear();
    };

    const unsubscribeDisconnect =
        channel instanceof WebServerChannel
            ? channel.onClientDisconnect((clientId) => cleanupClient(clientId))
            : () => {};

    register('applicationRegistry:subscribe', (event: ChannelEvent, bundleName: unknown, eventName: unknown) => {
        const bundle = String(bundleName ?? '');
        const evt = String(eventName ?? '');
        if (getFeatureManager().isApplicationDisabled(bundle)) {
            return { status: 'error', message: t('feature.application.disabled', { bundleName: bundle }) };
        }
        const application = ApplicationRegistry.getApplication(bundle);
        if (application === undefined) {
            return { status: 'error', message: `application ${bundle} not found` };
        }
        if (channel instanceof WebServerChannel) {
            channel.subscribeClient(event.senderId, `applicationRegistry:event:${evt}`);
        }
        const state = getOrCreateClientState(event.senderId);
        const key = subscriptionKey(bundle, evt);
        state.events.set(key, (state.events.get(key) ?? 0) + 1);
        application.addSubscriber(evt, state.subscriber);
        return { status: 'ok' };
    });

    register('applicationRegistry:unsubscribe', (event: ChannelEvent, bundleName: unknown, eventName: unknown) => {
        const bundle = String(bundleName ?? '');
        const evt = String(eventName ?? '');
        const application = ApplicationRegistry.getApplication(bundle);
        if (application === undefined) {
            return { status: 'error', message: `application ${bundle} not found` };
        }
        const state = clientStates.get(event.senderId);
        if (state) {
            application.removeSubscriber(evt, state.subscriber);
            const key = subscriptionKey(bundle, evt);
            const nextCount = (state.events.get(key) ?? 0) - 1;
            if (nextCount > 0) {
                state.events.set(key, nextCount);
            } else {
                state.events.delete(key);
            }
        }
        return { status: 'ok' };
    });

    register(
        'applicationRegistry:streamCall',
        async (event: ChannelEvent, bundleName: unknown, methodName: unknown, ...args: unknown[]) => {
            const bundle = String(bundleName ?? '');
            const method = String(methodName ?? '');
            if (getFeatureManager().isApplicationDisabled(bundle)) {
                return { status: 'error', message: t('feature.application.disabled', { bundleName: bundle }) };
            }
            const application = ApplicationRegistry.getApplication(bundle);
            const requestId = crypto.randomUUID();

            if (application === undefined) {
                return { status: 'error', message: `application ${bundle} not found` };
            }
            if (!ApplicationRegistry.hasApplicationWorker(application)) {
                return { status: 'error', message: `worker ${bundle} not found` };
            }
            // 先占位创建 state：等待期间断连时 cleanupClient 会删除并 markDestroyed 这同一个对象，
            // 避免 await 恢复后再 getOrCreateClientState 新建出不会被清理的孤儿 state。
            const hadState = clientStates.has(event.senderId);
            const state = getOrCreateClientState(event.senderId);
            const discardUnusedState = () => {
                if (
                    !hadState &&
                    clientStates.get(event.senderId) === state &&
                    state.events.size === 0 &&
                    state.activeStreams.size === 0
                ) {
                    clientStates.delete(event.senderId);
                    state.subscriber.markDestroyed();
                }
            };
            // 与 callWorker 一致：启动期 worker 可能尚未 spawn，等不到再按未初始化处理
            if (!(await ApplicationRegistry.ensureGlobalWorkerReady())) {
                discardUnusedState();
                return { status: 'error', message: 'global worker not initialized yet' };
            }
            // 内部 Web 通道协议错误串（客户端已断开收不到），不作为 UI 文案展示
            if (state.subscriber.isDestroyed()) {
                return { status: 'error', message: 'client disconnected' };
            }

            // 以下登记到 return 之间无 await，断连事件无法在登记中途插入，清理原子性保持完整
            const streamChannel = `applicationRegistry:streamChunk:${requestId}`;
            state.activeStreams.add(requestId);
            if (channel instanceof WebServerChannel) {
                channel.subscribeClient(event.senderId, streamChannel);
            }

            const finishStreamCleanup = () => {
                state.activeStreams.delete(requestId);
                ApplicationRegistry.pendingStreamRequests.delete(requestId);
                if (channel instanceof WebServerChannel) {
                    channel.unsubscribeClient(event.senderId, streamChannel);
                }
            };

            const callback = (chunk: unknown, error?: string) => {
                if (!state.subscriber.isDestroyed()) {
                    if (chunk === undefined) {
                        if (error !== undefined) {
                            channel.sendTo(event.senderId, streamChannel, null, error);
                        } else {
                            channel.sendTo(event.senderId, streamChannel);
                        }
                    } else {
                        channel.sendTo(event.senderId, streamChannel, chunk);
                    }
                }
                if (chunk === undefined) {
                    finishStreamCleanup();
                }
            };
            ApplicationRegistry.pendingStreamRequests.set(requestId, callback);

            const timer = setTimeout(() => {
                state.pendingTimers.delete(timer);
                if (state.subscriber.isDestroyed()) {
                    finishStreamCleanup();
                    return;
                }
                try {
                    ApplicationRegistry.getGlobalWorker().postMessage({
                        bundleName: bundle,
                        requestId,
                        methodName: method,
                        args,
                        stream: true
                    });
                } catch (error) {
                    const errMsg = toErrorMessage(error);
                    if (!state.subscriber.isDestroyed()) {
                        channel.sendTo(event.senderId, streamChannel, null, errMsg);
                    }
                    finishStreamCleanup();
                }
            }, 0);
            state.pendingTimers.add(timer);

            return { status: 'ok', requestId };
        }
    );

    register(
        'applicationRegistry:streamCallMainWorld',
        async (event: ChannelEvent, bundleName: unknown, methodName: unknown, ...args: unknown[]) => {
            const bundle = String(bundleName ?? '');
            const methodKey = String(methodName ?? '');
            if (getFeatureManager().isApplicationDisabled(bundle)) {
                return { status: 'error', message: t('feature.application.disabled', { bundleName: bundle }) };
            }
            const application = ApplicationRegistry.getApplication(bundle);
            const requestId = crypto.randomUUID();

            if (application === undefined) {
                return { status: 'error', message: `application ${bundle} not found` };
            }
            const method = (application as unknown as ApplicationDynamicStreamMemberTable)[methodKey];
            if (typeof method !== 'function') {
                return {
                    status: 'error',
                    message: `method ${methodKey} not found in application ${bundle}`
                };
            }

            const streamChannel = `applicationRegistry:streamChunk:${requestId}`;
            const state = getOrCreateClientState(event.senderId);
            if (channel instanceof WebServerChannel) {
                channel.subscribeClient(event.senderId, streamChannel);
            }

            const sendChunk = (chunk: unknown) => {
                if (state.subscriber.isDestroyed()) return;
                channel.sendTo(event.senderId, streamChannel, chunk);
            };
            const sendDone = (error?: string) => {
                if (state.subscriber.isDestroyed()) return;
                if (error !== undefined) {
                    channel.sendTo(event.senderId, streamChannel, null, error);
                } else {
                    channel.sendTo(event.senderId, streamChannel);
                }
            };

            const timer = setTimeout(() => {
                state.pendingTimers.delete(timer);
                if (state.subscriber.isDestroyed()) return;
                void (async () => {
                    try {
                        for await (const chunk of method.apply(application, args)) {
                            if (state.subscriber.isDestroyed()) return;
                            sendChunk(chunk);
                        }
                        sendDone();
                    } catch (error) {
                        logger.error(`streamCallMainWorld ${bundle}.${methodKey} error: ${error}`);
                        sendDone(toErrorMessage(error));
                    } finally {
                        if (channel instanceof WebServerChannel) {
                            channel.unsubscribeClient(event.senderId, streamChannel);
                        }
                    }
                })();
            }, 0);
            state.pendingTimers.add(timer);

            return { status: 'ok', requestId };
        }
    );

    return () => {
        unsubscribeDisconnect();
        for (const clientId of [...clientStates.keys()]) {
            cleanupClient(clientId);
        }
        for (const name of registeredChannels) {
            channel.removeHandler(name);
        }
    };
}
