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

import type { ChannelEvent, ServerChannel } from '../../../utils/channel.js';
import { WebServerChannel } from '../../../utils/web-channel.js';
import { NotificationManager } from '../../utils/notificationmgr.js';

interface WebNotificationSubscriber {
    readonly id: string;
    isDestroyed(): boolean;
    send(channelName: string, ...args: unknown[]): void;
    markDestroyed(): void;
}

function createWebNotificationSubscriber(channel: ServerChannel, senderId: string): WebNotificationSubscriber {
    let destroyed = false;
    return {
        id: `web:${senderId}`,
        isDestroyed: () => destroyed,
        send: (channelName: string, ...args: unknown[]) => {
            if (destroyed) return;
            channel.sendTo(senderId, channelName, ...args);
        },
        markDestroyed: () => {
            destroyed = true;
        }
    };
}

export function registerWebNotificationHandlers(channel: ServerChannel): () => void {
    const subscribers = new Map<string, WebNotificationSubscriber>();

    const cleanupSubscriber = (senderId: string): void => {
        const subscriber = subscribers.get(senderId);
        if (!subscriber) return;
        subscribers.delete(senderId);
        subscriber.markDestroyed();
        NotificationManager.getInstance().removeSubscriber(subscriber as never);
    };

    const unsubscribeDisconnect =
        channel instanceof WebServerChannel
            ? channel.onClientDisconnect((clientId) => cleanupSubscriber(clientId))
            : () => {};

    channel.handle('notification:sendNotification', (_event: ChannelEvent, ...args: unknown[]) => {
        try {
            NotificationManager.getInstance().sendNotification(...(args as [unknown, unknown, unknown, unknown]));
            return { status: 'ok' };
        } catch (error: unknown) {
            return {
                status: 'error',
                message: error instanceof Error ? error.message : String(error)
            };
        }
    });

    channel.handle('notification:subscribeNotification', (event: ChannelEvent) => {
        const senderId = event.senderId;
        if (channel instanceof WebServerChannel) {
            channel.subscribeClient(senderId, 'notification:notificationReceived');
        }
        let subscriber = subscribers.get(senderId);
        if (!subscriber) {
            subscriber = createWebNotificationSubscriber(channel, senderId);
            subscribers.set(senderId, subscriber);
        }
        NotificationManager.getInstance().addSubscriber(subscriber as never);
        return { status: 'ok' };
    });

    return () => {
        unsubscribeDisconnect();
        channel.removeHandler('notification:sendNotification');
        channel.removeHandler('notification:subscribeNotification');
        for (const clientId of [...subscribers.keys()]) {
            cleanupSubscriber(clientId);
        }
    };
}
