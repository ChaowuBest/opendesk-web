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

import type { AuthCapability, PluginAuthLoginFlow, PluginAuthLoginState } from './index.js';

export interface DeviceCodeAuthorization {
    deviceCode: string;
    userCode: string;
    verificationUrl: string;
    intervalSeconds?: number;
    /** verification URL 是否已内嵌 user_code，可直接打开完成授权 */
    codePrefilled?: boolean;
}

export type DeviceCodePollResult =
    | { status: 'pending'; intervalSeconds?: number }
    | { status: 'expired' }
    | { status: 'denied' }
    | { status: 'success'; token: Record<string, unknown> };

export interface DeviceCodeLoginFlowOptions {
    /** 宿主提供的浏览器打开能力；设备码轮询本身由插件实现 */
    auth: Pick<AuthCapability, 'openExternal'>;
    requestDeviceCode(): Promise<DeviceCodeAuthorization>;
    pollToken(deviceCode: string): Promise<DeviceCodePollResult>;
    /** 拿到 token 后由插件写入自己的凭据存储，并返回 completed/failed 状态 */
    onCompleted(token: Record<string, unknown>): Promise<PluginAuthLoginState> | PluginAuthLoginState;
    cancelledErrorCode?: string;
    expiredErrorCode?: string;
    deniedErrorCode?: string;
}

/**
 * RFC 8628 设备码登录流的通用状态机：
 * - 自动打开验证地址
 * - verification URL 已内嵌 user_code 时不再展示设备码，避免「闪一下」
 * - 轮询间隔、取消、过期/拒绝状态统一处理
 */
export function createDeviceCodeLoginFlow(options: DeviceCodeLoginFlowOptions): PluginAuthLoginFlow {
    let device: DeviceCodeAuthorization | null = null;
    let nextPollAt = 0;
    let cancelled = false;
    let browserOpened = false;

    const currentState = (): PluginAuthLoginState => {
        if (!device) return { status: 'ready' };
        if (device.codePrefilled && browserOpened) return { status: 'waiting' };
        return {
            status: 'device-code',
            code: device.userCode,
            verificationUrl: device.verificationUrl
        };
    };

    return {
        getState: currentState,
        async start() {
            device = await options.requestDeviceCode();
            nextPollAt = Date.now() + Math.max(Number(device.intervalSeconds) || 5, 1) * 1000;
            try {
                await options.auth.openExternal(device.verificationUrl);
                browserOpened = true;
            } catch {
                // 打不开浏览器时退回设备码，用户可以手动打开链接。
                browserOpened = false;
            }
            return currentState();
        },
        async poll() {
            if (cancelled) {
                return {
                    status: 'failed',
                    errorCode: options.cancelledErrorCode ?? 'model_auth.login_cancelled'
                };
            }
            if (!device) return currentState();
            if (Date.now() < nextPollAt) return currentState();

            const result = await options.pollToken(device.deviceCode);
            if (result.status === 'pending') {
                nextPollAt = Date.now() + Math.max(Number(result.intervalSeconds) || 5, 1) * 1000;
                return currentState();
            }
            if (result.status === 'expired') {
                return {
                    status: 'failed',
                    errorCode: options.expiredErrorCode ?? 'model_auth.device_code_expired'
                };
            }
            if (result.status === 'denied') {
                return {
                    status: 'failed',
                    errorCode: options.deniedErrorCode ?? 'model_auth.access_denied'
                };
            }
            return options.onCompleted(result.token);
        },
        async cancel() {
            cancelled = true;
        }
    };
}
