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

const PROVIDER_ID = 'github-copilot';
const ICON_FILE = 'icon.svg';
const CLIENT_ID = 'Iv1.b507a08c87ecfe98';
const DEVICE_CODE_URL = 'https://github.com/login/device/code';
const ACCESS_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const COPILOT_TOKEN_URL = 'https://api.github.com/copilot_internal/v2/token';
const COPILOT_API_BASE = 'https://api.githubcopilot.com';
const COPILOT_HEADERS = {
    'User-Agent': 'GitHubCopilotChat/0.35.0',
    'Editor-Version': 'vscode/1.107.0',
    'Editor-Plugin-Version': 'copilot-chat/0.35.0',
    'Copilot-Integration-Id': 'vscode-chat'
};

function readIconUrl(context) {
    try {
        const data = fs.readFileSync(path.join(context.pluginDir, ICON_FILE));
        return `data:image/svg+xml;base64,${data.toString('base64')}`;
    } catch {
        return undefined;
    }
}

async function requestDeviceCode(context) {
    const response = await context.auth.fetch(DEVICE_CODE_URL, {
        method: 'POST',
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'User-Agent': COPILOT_HEADERS['User-Agent']
        },
        body: JSON.stringify({ client_id: CLIENT_ID, scope: 'read:user' })
    });
    if (!response.ok) {
        const body = await response.text().catch(() => '');
        console.error(`[provider-copilot] device code request failed: ${response.status} ${body.slice(0, 300)}`);
        throw new Error(`model_auth.github_device_code_failed:${response.status}`);
    }
    const data = await response.json();
    if (!data?.device_code || !data?.user_code || !data?.verification_uri) {
        throw new Error('model_auth.github_device_code_invalid');
    }
    return data;
}

async function pollDeviceToken(context, deviceCode) {
    const response = await context.auth.fetch(ACCESS_TOKEN_URL, {
        method: 'POST',
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'User-Agent': COPILOT_HEADERS['User-Agent']
        },
        body: JSON.stringify({
            client_id: CLIENT_ID,
            device_code: deviceCode,
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
        })
    });
    if (!response.ok) {
        const body = await response.text().catch(() => '');
        console.error(`[provider-copilot] device token exchange failed: ${response.status} ${body.slice(0, 300)}`);
        throw new Error(`model_auth.github_token_failed:${response.status}`);
    }
    const data = await response.json();
    if (data?.access_token) return { status: 'success', accessToken: data.access_token };
    if (data?.error === 'authorization_pending') return { status: 'pending', interval: 5 };
    if (data?.error === 'slow_down') return { status: 'pending', interval: 10 };
    if (data?.error === 'expired_token') return { status: 'expired' };
    if (data?.error === 'access_denied') return { status: 'denied' };
    return { status: 'pending', interval: 5 };
}

function resolveExpiry(value, fallbackMs) {
    if (typeof value === 'number' && Number.isFinite(value)) {
        // GitHub returns epoch seconds; some enterprise/proxy variants return milliseconds.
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

async function requestCopilotToken(context, githubToken, scheme) {
    return context.auth.fetch(COPILOT_TOKEN_URL, {
        headers: {
            Accept: 'application/json',
            'X-GitHub-Api-Version': '2025-04-01',
            Authorization: `${scheme} ${githubToken}`,
            ...COPILOT_HEADERS
        }
    });
}

async function exchangeCopilotToken(context, githubToken) {
    let response = await requestCopilotToken(context, githubToken, 'Bearer');
    let body = await response.text().catch(() => '');

    // 部分 GitHub OAuth App token（gho_）只接受 `token` 方案；Bearer 被拒时再试一次。
    if ((response.status === 401 || response.status === 403) && body) {
        const retry = await requestCopilotToken(context, githubToken, 'token');
        if (retry.ok) {
            response = retry;
            body = await retry.text().catch(() => '');
        } else {
            const retryBody = await retry.text().catch(() => '');
            console.error(`[provider-copilot] token exchange failed: ${retry.status} ${retryBody.slice(0, 300)}`);
            throw new Error(`model_auth.copilot_token_failed:${retry.status}`);
        }
    }

    if (!response.ok) {
        console.error(`[provider-copilot] token exchange failed: ${response.status} ${body.slice(0, 300)}`);
        throw new Error(`model_auth.copilot_token_failed:${response.status}`);
    }

    let data;
    try {
        data = JSON.parse(body);
    } catch {
        throw new Error('model_auth.copilot_token_invalid');
    }
    if (!data?.token) throw new Error('model_auth.copilot_token_invalid');
    return data;
}

async function fetchGitHubUser(context, githubToken) {
    try {
        const response = await context.auth.fetch('https://api.github.com/user', {
            headers: {
                Accept: 'application/vnd.github+json',
                Authorization: `Bearer ${githubToken}`,
                'User-Agent': COPILOT_HEADERS['User-Agent']
            }
        });
        if (!response.ok) return undefined;
        const user = await response.json();
        if (!user?.login) return undefined;
        return {
            id: String(user.id ?? user.login),
            username: user.login,
            ...(user.email ? { email: user.email } : {}),
            ...(user.name ? { displayName: user.name } : {})
        };
    } catch {
        return undefined;
    }
}

let refreshPromise = null;

async function ensureCopilotToken(context, credentials) {
    const credential = credentials.read();
    if (!credential?.githubToken) throw new Error('model_auth.not_logged_in');
    if (credential.copilotToken && credential.copilotExpiresAt > Date.now() + 60_000) {
        return credential.copilotToken;
    }
    if (!refreshPromise) {
        refreshPromise = (async () => {
            const data = await exchangeCopilotToken(context, credential.githubToken);
            const next = {
                ...credential,
                copilotToken: data.token,
                copilotExpiresAt: resolveExpiry(data.expires_at, 25 * 60 * 1000)
            };
            credentials.write(next);
            return data.token;
        })().finally(() => {
            refreshPromise = null;
        });
    }
    return refreshPromise;
}

function toModels(payload) {
    const entries = Array.isArray(payload?.data) ? payload.data : [];
    const base = [];
    for (const entry of entries) {
        const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
        if (!id) continue;
        if (entry?.policy?.state === 'disabled') continue;
        const type = entry?.capabilities?.type;
        if (typeof type === 'string' && type !== 'chat') continue;
        // Copilot 同时提供 Chat Completions、Responses 和 Messages 端点；
        // OpenDesk 的 OpenAI 适配器只会打 /chat/completions，必须过滤掉其它协议模型。
        const endpoints = entry?.supported_endpoints;
        if (Array.isArray(endpoints) && endpoints.length > 0 && !endpoints.includes('/chat/completions')) {
            continue;
        }
        base.push(entry);
    }

    // 付费/学生套餐用 model_picker_enabled 标记真正可用的模型；
    // Free 套餐里该字段可能全为 false，此时退回 policy.state 已启用的集合。
    const picked = base.filter((entry) => entry?.model_picker_enabled === true);
    const selected = picked.length > 0 ? picked : base;
    console.error(
        `[provider-copilot] /models: ${entries.length} total, ${base.length} policy-enabled, ${picked.length} picker-enabled, ${selected.length} selected`
    );

    const seen = new Set();
    const models = [];
    for (const entry of selected) {
        const id = entry.id.trim();
        const alias = id.replace(/[^a-zA-Z0-9._-]/g, '-');
        if (!alias || seen.has(alias)) continue;
        seen.add(alias);
        const contextLength =
            Number(entry?.capabilities?.limits?.max_context_window_tokens) ||
            Number(entry?.limit?.context) ||
            undefined;
        const maxOutputTokens =
            Number(entry?.capabilities?.limits?.max_output_tokens) || Number(entry?.limit?.output) || undefined;
        models.push({
            alias,
            modelName: id,
            contextLength: contextLength && contextLength > 0 ? contextLength : undefined,
            maxOutputTokens: maxOutputTokens && maxOutputTokens > 0 ? maxOutputTokens : undefined,
            vision: entry?.capabilities?.supports?.vision === true
        });
    }
    return models;
}

async function fetchCopilotModels(context, credentials) {
    const token = await ensureCopilotToken(context, credentials);
    const response = await context.auth.fetch(`${COPILOT_API_BASE}/models`, {
        headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
            ...COPILOT_HEADERS
        }
    });
    if (!response.ok) throw new Error(`model_auth.copilot_models_failed:${response.status}`);
    return toModels(await response.json());
}

async function getStatus(context, credentials) {
    const credential = credentials.read();
    if (!credential?.githubToken) return { loggedIn: false };
    try {
        // 状态查询同时验证 Copilot token 是否还能刷新；过期且无法刷新时让用户重新登录。
        await ensureCopilotToken(context, credentials);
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
        requestDeviceCode: async () => {
            const device = await requestDeviceCode(context);
            return {
                deviceCode: device.device_code,
                userCode: device.user_code,
                verificationUrl: device.verification_uri_complete || device.verification_uri,
                intervalSeconds: device.interval,
                codePrefilled: Boolean(device.verification_uri_complete)
            };
        },
        async pollToken(deviceCode) {
            const result = await pollDeviceToken(context, deviceCode);
            if (result.status === 'success') {
                return { status: 'success', token: { access_token: result.accessToken } };
            }
            if (result.status === 'expired') return { status: 'expired' };
            if (result.status === 'denied') return { status: 'denied' };
            return { status: 'pending', intervalSeconds: result.interval };
        },
        async onCompleted(token) {
            const githubToken = String(token.access_token);
            const copilot = await exchangeCopilotToken(context, githubToken);
            const account = await fetchGitHubUser(context, githubToken);
            credentials.write({
                githubToken,
                copilotToken: copilot.token,
                copilotExpiresAt: resolveExpiry(copilot.expires_at, 25 * 60 * 1000),
                ...(account ? { account } : {})
            });
            return { status: 'completed', ...(account ? { account } : {}) };
        }
    });
}

export default definePlugin({
    id: 'provider-copilot',
    async setup(context) {
        const credentials = createPluginCredentialStore(context.dataDir, 'copilot-credential.json');
        const providerRegistration = context.registry.registerModelProvider({
            id: PROVIDER_ID,
            displayName: { en: 'GitHub Copilot', zh: 'GitHub Copilot' },
            protocol: 'openai',
            baseUrl: COPILOT_API_BASE,
            models: [],
            getIconUrl: () => readIconUrl(context),
            loginMethods: [
                {
                    id: 'github-device',
                    type: 'device-code',
                    displayName: { en: 'Login with GitHub', zh: '使用 GitHub 登录' }
                }
            ],
            createLoginFlow: async () => createLoginFlow(context, credentials),
            getStatus: () => getStatus(context, credentials),
            logout: async () => credentials.clear(),
            listModels: () => fetchCopilotModels(context, credentials)
        });

        // 应用重启后凭据仍在，但模型可用性可能已变化：后台刷新一次，避免继续展示账号无权使用的模型。
        if ((await getStatus(context, credentials)).loggedIn) {
            void fetchCopilotModels(context, credentials)
                .then((models) => context.registry.updateModelProviderModels(PROVIDER_ID, models))
                .catch((error) => {
                    console.error('[provider-copilot] startup model refresh failed', error);
                });
        }

        const hookRegistration = context.hooks.on(
            'chat.headers',
            async (input, output) => {
                if (input.model?.provider?.providerName !== PROVIDER_ID) return;
                const token = await ensureCopilotToken(context, credentials);
                Object.assign(output.headers, {
                    Authorization: `Bearer ${token}`,
                    'Openai-Intent': 'conversation-edits',
                    'X-Initiator': 'user',
                    ...COPILOT_HEADERS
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
