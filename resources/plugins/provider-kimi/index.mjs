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

import fs from 'node:fs';
import path from 'node:path';
import { createDeviceCodeLoginFlow, createPluginCredentialStore, definePlugin } from '@bitclub.ai/opendesk-plugin-sdk';

const PROVIDER_ID = 'kimi';
const ICON_FILE = 'icon.ico';
const OAUTH_HOST = 'https://auth.kimi.com';
// Kimi Code CLI 的公开 OAuth 客户端；Kimi Code 只提供 RFC 8628 设备授权，没有
// 可供第三方复用的回调地址，因此这里同样使用设备码。
const CLIENT_ID = '17e5f671-d194-4dfb-9706-5516cb48c098';
const DEVICE_CODE_URL = `${OAUTH_HOST}/api/oauth/device_authorization`;
const TOKEN_URL = `${OAUTH_HOST}/api/oauth/token`;
const API_BASE = 'https://api.kimi.com/coding/v1';
// 与 kimi-cli 一致：剩余有效期不足 max(5 分钟, 有效期的一半) 时刷新。
const REFRESH_MIN_THRESHOLD_MS = 5 * 60 * 1000;

function readIconUrl(context) {
    try {
        const data = fs.readFileSync(path.join(context.pluginDir, ICON_FILE));
        return `data:image/x-icon;base64,${data.toString('base64')}`;
    } catch {
        return undefined;
    }
}

function formHeaders() {
    return {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'opendesk'
    };
}

async function requestDeviceCode(context) {
    const response = await context.auth.fetch(DEVICE_CODE_URL, {
        method: 'POST',
        headers: formHeaders(),
        body: new URLSearchParams({ client_id: CLIENT_ID }).toString()
    });
    if (!response.ok) {
        const body = await response.text().catch(() => '');
        console.error(`[provider-kimi] device code request failed: ${response.status} ${body.slice(0, 300)}`);
        throw new Error(`model_auth.kimi_device_code_failed:${response.status}`);
    }
    const data = await response.json();
    const verificationUrl = data?.verification_uri_complete || data?.verification_uri;
    if (!data?.device_code || !data?.user_code || !verificationUrl) {
        throw new Error('model_auth.kimi_device_code_invalid');
    }
    return { ...data, verificationUrl, codePrefilled: Boolean(data?.verification_uri_complete) };
}

async function pollDeviceToken(context, deviceCode) {
    const response = await context.auth.fetch(TOKEN_URL, {
        method: 'POST',
        headers: formHeaders(),
        body: new URLSearchParams({
            client_id: CLIENT_ID,
            device_code: deviceCode,
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
        }).toString()
    });
    let data = null;
    try {
        data = await response.json();
    } catch {
        data = null;
    }
    // RFC 8628 的 pending/expired 通常以 HTTP 400 返回，必须先解析 body 再判断状态码。
    if (response.status >= 500) {
        console.error(`[provider-kimi] device token exchange failed: ${response.status}`);
        throw new Error(`model_auth.kimi_token_failed:${response.status}`);
    }
    if (data?.access_token) return { status: 'success', token: data };
    if (data?.error === 'authorization_pending') return { status: 'pending', interval: 5 };
    if (data?.error === 'slow_down') return { status: 'pending', interval: 10 };
    if (data?.error === 'expired_token') return { status: 'expired' };
    if (data?.error === 'access_denied') return { status: 'denied' };
    if (!response.ok) {
        console.error(`[provider-kimi] device token exchange failed: ${response.status} ${JSON.stringify(data)}`);
        throw new Error(`model_auth.kimi_token_failed:${response.status}`);
    }
    return { status: 'pending', interval: 5 };
}

function resolveExpiry(value, fallbackMs) {
    if (typeof value === 'number' && Number.isFinite(value)) {
        // Kimi 返回 epoch 秒；部分代理实现会返回毫秒。
        return value > 10_000_000_000 ? value : value * 1000;
    }
    if (typeof value === 'string') {
        const numeric = Number(value);
        if (Number.isFinite(numeric) && numeric > 0) {
            return numeric > 10_000_000_000 ? numeric : numeric * 1000;
        }
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return Date.now() + fallbackMs;
}

function refreshThreshold(expiresInSeconds) {
    const expiresIn = Number(expiresInSeconds) || 0;
    return Math.max(REFRESH_MIN_THRESHOLD_MS, expiresIn * 500);
}

function toCredential(token) {
    const expiresIn = Number(token.expires_in) || 0;
    return {
        accessToken: String(token.access_token),
        ...(token.refresh_token ? { refreshToken: String(token.refresh_token) } : {}),
        tokenType: typeof token.token_type === 'string' ? token.token_type : 'Bearer',
        scope: typeof token.scope === 'string' ? token.scope : '',
        expiresAt: resolveExpiry(token.expires_at, expiresIn > 0 ? expiresIn * 1000 : 3600 * 1000),
        expiresIn
    };
}

function decodeJwtPayload(token) {
    if (typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length < 2) return null;
    try {
        const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
        const parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

/** Kimi 没有公开的用户信息接口，只能尽量从 id_token 里取展示名。 */
function accountFromToken(token) {
    const payload = decodeJwtPayload(token?.id_token);
    if (!payload) return undefined;
    const id = payload.sub ?? payload.user_id ?? payload.uid;
    if (id === undefined && !payload.name && !payload.email) return undefined;
    return {
        id: String(id ?? payload.email ?? payload.name),
        username: String(payload.preferred_username ?? payload.name ?? payload.email ?? id ?? 'kimi'),
        ...(typeof payload.email === 'string' ? { email: payload.email } : {}),
        ...(typeof payload.name === 'string' ? { displayName: payload.name } : {})
    };
}

let refreshPromise = null;

async function refreshAccessToken(context, credentials, credential) {
    const response = await context.auth.fetch(TOKEN_URL, {
        method: 'POST',
        headers: formHeaders(),
        body: new URLSearchParams({
            client_id: CLIENT_ID,
            grant_type: 'refresh_token',
            refresh_token: credential.refreshToken
        }).toString()
    });
    if (!response.ok) {
        const body = await response.text().catch(() => '');
        console.error(`[provider-kimi] token refresh failed: ${response.status} ${body.slice(0, 300)}`);
        throw new Error(`model_auth.kimi_refresh_failed:${response.status}`);
    }
    let data;
    try {
        data = await response.json();
    } catch {
        throw new Error('model_auth.kimi_token_invalid');
    }
    if (!data?.access_token) throw new Error('model_auth.kimi_token_invalid');
    const next = {
        ...credential,
        ...toCredential(data),
        // 刷新响应可能不轮换 refresh_token，缺失时继续使用旧值。
        refreshToken: data.refresh_token ? String(data.refresh_token) : credential.refreshToken
    };
    credentials.write(next);
    return next.accessToken;
}

async function ensureAccessToken(context, credentials) {
    const credential = credentials.read();
    if (!credential?.accessToken) throw new Error('model_auth.not_logged_in');

    const remaining = Number(credential.expiresAt) - Date.now();
    const threshold = refreshThreshold(credential.expiresIn);
    if (remaining > threshold) return credential.accessToken;
    if (!credential.refreshToken) throw new Error('model_auth.not_logged_in');

    if (!refreshPromise) {
        refreshPromise = refreshAccessToken(context, credentials, credential).finally(() => {
            refreshPromise = null;
        });
    }
    return refreshPromise;
}

function toModels(payload) {
    const entries = Array.isArray(payload?.data) ? payload.data : [];
    const seen = new Set();
    const models = [];
    for (const entry of entries) {
        const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
        if (!id) continue;
        const alias = id.replace(/[^a-zA-Z0-9._-]/g, '-');
        if (!alias || seen.has(alias)) continue;
        seen.add(alias);
        const contextLength =
            Number(entry?.context_length) ||
            Number(entry?.max_context_length) ||
            Number(entry?.capabilities?.limits?.max_context_window_tokens) ||
            undefined;
        const maxOutputTokens =
            Number(entry?.max_output_tokens) || Number(entry?.capabilities?.limits?.max_output_tokens) || undefined;
        models.push({
            alias,
            modelName: id,
            contextLength: contextLength && contextLength > 0 ? contextLength : undefined,
            maxOutputTokens: maxOutputTokens && maxOutputTokens > 0 ? maxOutputTokens : undefined,
            vision: entry?.supports_image_in === true
        });
    }
    return models;
}

async function fetchKimiModels(context, credentials) {
    const token = await ensureAccessToken(context, credentials);
    const response = await context.auth.fetch(`${API_BASE}/models`, {
        headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
            'User-Agent': 'opendesk'
        }
    });
    if (!response.ok) throw new Error(`model_auth.kimi_models_failed:${response.status}`);
    return toModels(await response.json());
}

async function getStatus(context, credentials) {
    const credential = credentials.read();
    if (!credential?.accessToken) return { loggedIn: false };
    try {
        // 状态查询同时验证 token 是否还能刷新；过期且无法刷新时让用户重新登录。
        await ensureAccessToken(context, credentials);
    } catch {
        return { loggedIn: false };
    }
    return {
        loggedIn: true,
        ...(credential.account ? { account: credential.account } : {})
    };
}

function createLoginFlow(context, credentials) {
    return createDeviceCodeLoginFlow({
        auth: context.auth,
        async requestDeviceCode() {
            const device = await requestDeviceCode(context);
            return {
                deviceCode: device.device_code,
                userCode: device.user_code,
                verificationUrl: device.verificationUrl,
                intervalSeconds: device.interval,
                codePrefilled: device.codePrefilled
            };
        },
        async pollToken(deviceCode) {
            const result = await pollDeviceToken(context, deviceCode);
            if (result.status === 'success') return { status: 'success', token: result.token };
            if (result.status === 'expired') return { status: 'expired' };
            if (result.status === 'denied') return { status: 'denied' };
            return { status: 'pending', intervalSeconds: result.interval };
        },
        onCompleted(token) {
            const account = accountFromToken(token);
            credentials.write({
                ...toCredential(token),
                ...(account ? { account } : {})
            });
            return { status: 'completed', ...(account ? { account } : {}) };
        }
    });
}

export default definePlugin({
    id: 'provider-kimi',
    async setup(context) {
        const credentials = createPluginCredentialStore(context.dataDir, 'kimi-credential.json');
        const providerRegistration = context.registry.registerModelProvider({
            id: PROVIDER_ID,
            displayName: { en: 'Kimi Code', zh: 'Kimi Code' },
            protocol: 'openai',
            baseUrl: API_BASE,
            models: [],
            getIconUrl: () => readIconUrl(context),
            loginMethods: [
                {
                    id: 'kimi-device',
                    type: 'device-code',
                    displayName: { en: 'Sign in with Kimi', zh: '使用 Kimi 账号登录' }
                }
            ],
            createLoginFlow: async () => createLoginFlow(context, credentials),
            getStatus: () => getStatus(context, credentials),
            logout: async () => credentials.clear(),
            listModels: () => fetchKimiModels(context, credentials)
        });

        // 凭据在重启后仍然有效，但订阅可用的模型可能变化，启动时后台同步一次。
        if ((await getStatus(context, credentials)).loggedIn) {
            void fetchKimiModels(context, credentials)
                .then((models) => context.registry.updateModelProviderModels(PROVIDER_ID, models))
                .catch((error) => {
                    console.error('[provider-kimi] startup model refresh failed', error);
                });
        }

        const hookRegistration = context.hooks.on(
            'chat.headers',
            async (input, output) => {
                if (input.model?.provider?.providerName !== PROVIDER_ID) return;
                const token = await ensureAccessToken(context, credentials);
                Object.assign(output.headers, {
                    Authorization: `Bearer ${token}`,
                    'User-Agent': 'opendesk'
                });
            },
            { failureMode: 'closed' }
        );

        return {
            async dispose() {
                await hookRegistration.dispose();
                await providerRegistration.dispose();
            }
        };
    }
});
