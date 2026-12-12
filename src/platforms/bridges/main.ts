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

import { NativeBridge, NaiveNativeBridge } from './common.js';
import { dispatchNativeBridgeCall } from './dispatcher.js';
import { logger } from '../../main/utils/logger.js';
import {
    app,
    ipcMain,
    type Event,
    type IpcMainInvokeEvent,
    type WebContentsDidStartNavigationEventParams
} from 'electron';
import { getNativeBridge as getOpenHarmonyNativeBridge } from './harmonyos/index.js';
import { getNativeBridge as getDarwinNativeBridge } from './darwin/index.js';

import { getNativeBridge as getWindowsNativeBridge } from './win32/index.js';
import { getNativeBridge as getLinuxNativeBridge } from './linux/index.js';

let registeredBridge: NativeBridge = new NaiveNativeBridge();

function initializeNativeBridge(): void {
    registeredBridge = new NaiveNativeBridge();
    switch (process.platform as string) {
        case 'win32':
            registeredBridge = getWindowsNativeBridge();
            break;
        case 'linux':
            registeredBridge = getLinuxNativeBridge();
            break;
        case 'darwin': {
            const darwinBridge = getDarwinNativeBridge();
            if (darwinBridge) {
                registeredBridge = darwinBridge;
                logger.info('darwin native bridge initialized');
            }
            break;
        }
        case 'openharmony': {
            const bridge = getOpenHarmonyNativeBridge();
            if (bridge) {
                registeredBridge = bridge;
                logger.info('openHarmony native bridge initialized');
            }
            break;
        }
    }
}

function createSpeechDispatcher(bridge: NativeBridge) {
    let pending = Promise.resolve();
    let owner: { frame: NonNullable<IpcMainInvokeEvent['senderFrame']>; detach: () => void } | undefined;

    function enqueue<T>(operation: () => Promise<T>): Promise<T> {
        const call = pending.then(operation);
        pending = call.then(
            () => {},
            () => {}
        );
        return call;
    }

    async function releaseOwner() {
        owner?.detach();
        owner = undefined;
        return dispatchNativeBridgeCall(bridge, 'speechKit:release');
    }

    return (event: IpcMainInvokeEvent, method: string, args: unknown[]) => {
        const frame = event.senderFrame;
        const { sender } = event;
        return enqueue(async () => {
            if (method === 'speechKit:initialize') {
                if (!frame || frame.isDestroyed()) throw new Error('Speech frame unavailable');
                if (owner?.frame.isDestroyed()) await releaseOwner();
                if (owner) throw new Error('Speech session already active');

                const close = () => {
                    void enqueue(async () => {
                        if (owner?.detach === detach) await releaseOwner();
                    }).catch((error) => logger.warn('Failed to release speech session', error));
                };
                const onNavigation = (details: Event<WebContentsDidStartNavigationEventParams>) => {
                    if (!details.isSameDocument && details.frame === frame) close();
                };
                const detach = () => {
                    sender.off('did-start-navigation', onNavigation);
                    sender.off('render-process-gone', close);
                    sender.off('destroyed', close);
                };
                owner = { frame, detach };
                sender.on('did-start-navigation', onNavigation);
                sender.once('render-process-gone', close);
                sender.once('destroyed', close);
                try {
                    return await dispatchNativeBridgeCall(bridge, method, args);
                } catch (error) {
                    await releaseOwner().catch((failure) => logger.warn('Failed to release speech session', failure));
                    throw error;
                }
            } else if (!owner || owner.frame !== frame) {
                if (method === 'speechKit:release') return { status: 'ok', data: undefined };
                throw new Error('Speech session unavailable to this frame');
            }
            if (method === 'speechKit:release') return releaseOwner();
            return dispatchNativeBridgeCall(bridge, method, args);
        });
    };
}

export function registerNativeBridge(): void {
    logger.info('registering native bridge');
    initializeNativeBridge();
    const dispatchSpeech = createSpeechDispatcher(registeredBridge);

    ipcMain.handle('native:call', async (event, method, ...args) => {
        logger.info(`native bridge call: ${method}(${args.map((arg) => JSON.stringify(arg)).join(', ')})`);
        // Unpackaged Electron would register its bare executable without the dev app entrypoint.
        // Keep removal available so existing development startup entries can be cleaned up.
        // The internal IPC error token is translated into a localized notice by the renderer.
        if (method === 'startupKit:delegateSetting' && args[0] === true && !app.isPackaged) {
            throw new Error('STARTUP_DEV_MODE');
        }
        if (
            method === 'speechKit:initialize' ||
            method === 'speechKit:start' ||
            method === 'speechKit:peek' ||
            method === 'speechKit:stop' ||
            method === 'speechKit:release'
        ) {
            return dispatchSpeech(event, method, args);
        }
        return dispatchNativeBridgeCall(registeredBridge, method, args);
    });
}

export function resolveNativeBridge(): NativeBridge {
    return registeredBridge;
}
