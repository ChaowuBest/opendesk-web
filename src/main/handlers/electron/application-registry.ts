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
import type { IpcMain } from 'electron';
import { toErrorMessage } from '../../../common/utils/error.js';
import type { ServerChannel } from '../../../utils/channel.js';
import { ApplicationRegistry } from '../../applications/registry.js';
import { logger } from '../../utils/logger.js';
import { registerSharedApplicationRegistryHandlers } from '../application-registry.js';
import { createElectronMainChannel } from './channel.js';

/** 流式方法：返回值需可被 for await 迭代 */
type ApplicationDynamicStreamMethod = ((...args: unknown[]) => AsyncIterable<unknown>) | undefined;
type ApplicationDynamicStreamMemberTable = Record<string, ApplicationDynamicStreamMethod>;

/**
 * 注册应用注册器 IPC 处理程序
 *
 * ensureFullyLoaded：所有应用延迟资源的共享加载屏障（建任务等场景需要全量资源）。
 * ensureApplicationLoaded：只等待单个应用自身的延迟资源（打开应用的首屏路径用它，
 * 避免被其它应用 / 遥测 / 浏览器初始化拖住）。
 */
export function registerApplicationRegistryHandlers(
    ipcMain: IpcMain,
    ensureFullyLoaded: (forTaskView?: boolean) => Promise<void> = (forTaskView) =>
        forTaskView ? ApplicationRegistry.waitForTaskViewResources() : ApplicationRegistry.ensureFullyLoaded(),
    ensureApplicationLoaded: (bundleName: string) => Promise<void> = (bundleName) =>
        ApplicationRegistry.ensureApplicationLoaded(bundleName),
    channel?: ServerChannel
): () => void {
    const targetChannel = channel ?? createElectronMainChannel(ipcMain);
    const disposeShared = registerSharedApplicationRegistryHandlers(targetChannel, {
        ensureFullyLoaded,
        ensureApplicationLoaded
    });

    ipcMain.handle('applicationRegistry:streamCall', async (event, bundleName, methodName, ...args) => {
        const application = ApplicationRegistry.getApplication(bundleName);
        const requestId = crypto.randomUUID();

        if (application === undefined) {
            return { status: 'error', message: `application ${bundleName} not found` };
        }
        if (!ApplicationRegistry.hasApplicationWorker(application)) {
            return { status: 'error', message: `worker ${bundleName} not found` };
        }
        // 与 callWorker 一致：启动期 worker 可能尚未 spawn，等不到再按未初始化处理
        if (!(await ApplicationRegistry.ensureGlobalWorkerReady())) {
            return { status: 'error', message: 'global worker not initialized yet' };
        }
        // 等待 worker 期间窗口关闭或 frame 销毁时不再启动流（内部 IPC 协议错误串，不作为 UI 文案展示）。
        // frame 销毁后 senderFrame getter 会返回 null，同样视为调用方已消失
        const callerGone = () =>
            event.sender.isDestroyed() || event.senderFrame === null || event.senderFrame.isDestroyed();
        if (callerGone()) {
            return { status: 'error', message: 'caller frame destroyed' };
        }

        try {
            const callback = (chunk: any, error?: string) => {
                if (callerGone()) {
                    ApplicationRegistry.pendingStreamRequests.delete(requestId);
                    return;
                }
                event.senderFrame?.send?.(`applicationRegistry:streamChunk:${requestId}`, chunk, error);
            };
            ApplicationRegistry.pendingStreamRequests.set(requestId, callback);

            ApplicationRegistry.getGlobalWorker().postMessage({
                bundleName: bundleName,
                requestId: requestId,
                methodName: methodName,
                args: args,
                stream: true
            });

            return { status: 'ok', requestId: requestId };
        } catch (error) {
            ApplicationRegistry.pendingStreamRequests.delete(requestId);
            return { status: 'error', message: toErrorMessage(error) };
        }
    });

    ipcMain.handle('applicationRegistry:streamCallMainWorld', async (event, bundleName, methodName, ...args) => {
        const application = ApplicationRegistry.getApplication(bundleName);
        const requestId = crypto.randomUUID();

        if (application === undefined) {
            return { status: 'error', message: `application ${bundleName} not found` };
        }
        const method = (application as unknown as ApplicationDynamicStreamMemberTable)[methodName];
        if (method === undefined) {
            return {
                status: 'error',
                message: `method ${methodName} not found in application ${bundleName}`
            };
        }

        const send = (chunk: any, error?: string) => {
            event.senderFrame?.send?.(`applicationRegistry:streamChunk:${requestId}`, chunk, error);
        };

        (async () => {
            try {
                for await (const chunk of method.apply(application, args)) {
                    send(chunk);
                }
                send(undefined);
            } catch (error) {
                logger.error(`streamCallMainWorld ${bundleName}.${methodName} error: ${error}`);
                send(undefined, toErrorMessage(error));
            }
        })();

        return { status: 'ok', requestId };
    });

    ipcMain.handle('applicationRegistry:subscribe', async (event, bundleName, eventName) => {
        const application = ApplicationRegistry.getApplication(bundleName);
        if (application === undefined) {
            return { status: 'error', message: `application ${bundleName} not found` };
        }
        application.addSubscriber(eventName, event.senderFrame);
        return { status: 'ok' };
    });

    ipcMain.handle('applicationRegistry:unsubscribe', async (event, bundleName, eventName) => {
        const application = ApplicationRegistry.getApplication(bundleName);
        if (application === undefined) {
            return { status: 'error', message: `application ${bundleName} not found` };
        }
        application.removeSubscriber(eventName, event.senderFrame);
        return { status: 'ok' };
    });

    return () => {
        disposeShared();
        ipcMain.removeHandler('applicationRegistry:streamCall');
        ipcMain.removeHandler('applicationRegistry:streamCallMainWorld');
        ipcMain.removeHandler('applicationRegistry:subscribe');
        ipcMain.removeHandler('applicationRegistry:unsubscribe');
    };
}
