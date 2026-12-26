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

/**
 * 灵感社区来源（渠道）的领域模型。
 *
 * 一个来源就是一份「托管在某个地址上的灵感社区清单 catalog.json」。插件提供的来源由宿主
 * 动态读取，不进入用户配置。用户配置（`applications.inspiration.channels`）中：
 * - 系统默认（官方）来源固定排在最前面，地址写死在 `INSPIRATION_COMMUNITY_CATALOG_URL`
 *   （GitCode 归档 release 的静态资产），用户只能启/禁，不能改名、改地址或删除；
 * - 用户添加的来源由用户自己填名字和清单地址，添加/修改前必须联网验证清单可解析。
 *
 * 本文件只放与 Electron / 文件系统无关的逻辑（归一化、校验、联网验证），
 * 便于单元测试覆盖；真正的新增/删除/启停由 electron.ts 负责落配置。
 */

import { t } from './locale/main.js';
import { parseCommunityCatalogDocument, INSPIRATION_COMMUNITY_CATALOG_URL } from './community.js';
import {
    INSPIRATION_PLUGIN_CHANNEL_PREFIX,
    OFFICIAL_INSPIRATION_CHANNEL_ID,
    type InspirationCommunityCaseEntry
} from './common.js';
import { toErrorMessage } from '../../../common/utils/error.js';

// 官方清单地址直接复用 community.ts 的常量（GitCode 归档 catalog.json），
// 两处引用同一份定义，官方地址变更时不会出现两处不同步；
// 官方渠道 id 定义在 common.ts：渲染层渠道页签按它兜底，不能经 community.ts 进 renderer 构建链
export { INSPIRATION_COMMUNITY_CATALOG_URL, OFFICIAL_INSPIRATION_CHANNEL_ID };

/** 插件仓库在 provider 汇总时的数量上限（跨插件合计），超过的仓库不进入灵感页 */
export const MAX_PLUGIN_INSPIRATION_CHANNELS = 5;

/** 插件提供的来源：独立命名空间（`plugin:` 前缀），不进入用户配置，随插件生命周期变化。 */
let pluginChannelProvider: (() => InspirationChannel[]) | undefined;

export function registerInspirationChannelProvider(provider: () => InspirationChannel[]): () => void {
    pluginChannelProvider = provider;
    return () => {
        if (pluginChannelProvider === provider) pluginChannelProvider = undefined;
    };
}

export function hasPluginInspirationChannelProvider(): boolean {
    return pluginChannelProvider !== undefined;
}

export function listPluginInspirationChannels(): InspirationChannel[] {
    return pluginChannelProvider?.() ?? [];
}

/** 自定义来源数量上限（系统默认来源不计入）：每个来源在灵感页占一个页签，不设上限会被异常配置撑爆界面 */
export const MAX_INSPIRATION_CHANNELS = 20;

/** 添加/编辑来源时的联网校验超时 */
export const INSPIRATION_CHANNEL_VERIFY_TIMEOUT_MS = 15000;

/**
 * 一个灵感社区来源。
 *
 * `id` 在整份配置里唯一；系统默认来源的 `id` 固定为 `OFFICIAL_INSPIRATION_CHANNEL_ID`，
 * 且它的 `name` 恒为空串——展示名由界面按当前语言解析（见 electron.ts 的 listInspirationChannels）。
 */
export interface InspirationChannel {
    id: string;
    name: string;
    url: string;
    /** 是否启用；禁用的来源不会出现在灵感社区页签里 */
    isEnabled: boolean;
}

/** 传给渲染层的来源描述：名字已按当前语言解析好 */
export interface InspirationChannelView {
    id: string;
    /** 展示名（系统默认来源按语言解析，自定义来源是用户填的名字） */
    name: string;
    url: string;
    isEnabled: boolean;
    /** 系统默认来源：不支持编辑/删除，只能启停 */
    isDefault: boolean;
}

function asText(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

/**
 * 把配置里的来源数组归一化成「系统默认来源 + 用户来源」的有序列表。
 *
 * 配置是用户可改的（也能被外部工具直接编辑），因此这里按「能救则救」处理：
 * - 配置里没有系统默认来源时补一条（默认启用），旧版本配置升级后照样能用；
 * - 缺地址 / 缺 id 的自定义来源直接丢弃——它们在界面上点了也只会报错；
 * - id 重复时保留先出现的那条，避免同一来源在界面上出现两次。
 */
export function normalizeInspirationChannels(raw: unknown): InspirationChannel[] {
    const list = Array.isArray(raw) ? raw : [];
    let officialEnabled = true;
    let officialSeen = false;
    const custom: InspirationChannel[] = [];
    const seen = new Set<string>([OFFICIAL_INSPIRATION_CHANNEL_ID]);

    for (const item of list) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const record = item as Record<string, unknown>;
        const id = asText(record.id);
        if (!id || id.startsWith(INSPIRATION_PLUGIN_CHANNEL_PREFIX)) continue;
        const isEnabled = record.isEnabled !== false;
        if (id === OFFICIAL_INSPIRATION_CHANNEL_ID) {
            // 与自定义来源一致：id 重复时保留先出现的那条
            if (!officialSeen) {
                officialSeen = true;
                officialEnabled = isEnabled;
            }
            continue;
        }
        const url = asText(record.url);
        if (!url) continue;
        if (seen.has(id)) continue;
        seen.add(id);
        custom.push({ id, name: asText(record.name) || url, url, isEnabled });
    }

    // 系统默认来源的地址始终取常量：配置里的旧地址不该盖掉当前官方地址
    return [
        {
            id: OFFICIAL_INSPIRATION_CHANNEL_ID,
            name: '',
            url: INSPIRATION_COMMUNITY_CATALOG_URL,
            isEnabled: officialEnabled
        },
        ...custom
    ];
}

/** 校验并规范化用户输入的来源名称 */
export function normalizeInspirationChannelName(raw: unknown): string {
    const name = asText(raw);
    if (!name) {
        throw new Error(t('error.channelNameMissing'));
    }
    if (name.length > 80) {
        throw new Error(t('error.channelNameTooLong'));
    }
    return name;
}

/**
 * 校验并规范化清单地址。
 *
 * 只接受 http(s)：清单会被主进程直接请求并把结果交给解析器，`file:` / `javascript:`
 * 这类协议既没有意义也不该被放行。
 */
export function normalizeInspirationChannelUrl(raw: unknown): string {
    const value = asText(raw);
    if (!value) {
        throw new Error(t('error.channelUrlMissing'));
    }
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new Error(t('error.channelUrlInvalid', { url: value }));
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error(t('error.channelUrlInvalid', { url: value }));
    }
    return url.toString();
}

/** 来源名是否已被其它来源占用（大小写不敏感，系统默认来源的名字也算占用） */
export function assertInspirationChannelNameAvailable(
    channels: readonly InspirationChannel[],
    name: string,
    officialName: string,
    exceptId?: string
): void {
    const target = name.trim().toLowerCase();
    if (!target) return;
    // 系统默认来源不能改名，所以它的名字永远被占用
    if (officialName.trim().toLowerCase() === target) {
        throw new Error(t('error.channelNameExists', { name }));
    }
    for (const channel of channels) {
        if (channel.id === OFFICIAL_INSPIRATION_CHANNEL_ID || channel.id === exceptId) continue;
        if (channel.name.trim().toLowerCase() === target) {
            throw new Error(t('error.channelNameExists', { name }));
        }
    }
}

/** 来源地址是否已被其它来源占用 */
export function assertInspirationChannelUrlAvailable(
    channels: readonly InspirationChannel[],
    url: string,
    exceptId?: string
): void {
    for (const channel of channels) {
        if (channel.id === exceptId) continue;
        if (channel.url === url) {
            throw new Error(t('error.channelUrlExists', { url }));
        }
    }
}

export interface FetchInspirationChannelCatalogOptions {
    /** 请求实现：主进程传入走代理的平台 fetch */
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
}

/**
 * 联网验证来源：把地址当作灵感社区清单拉下来并完整解析一遍。
 *
 * 这里刻意用严格解析（不是取清单时的「单条容错」）：用户点「确定」时要回答的是
 * 「这个地址确实是一份可用的灵感社区清单吗」，任何一条写坏都该让用户先修好，
 * 而不是存下来之后在灵感页里悄悄少几个案例。
 *
 * @returns 解析出来的清单条目（调用方只用长度，测试里也好断言）
 */
export async function fetchInspirationChannelCatalog(
    url: string,
    options: FetchInspirationChannelCatalogOptions = {}
): Promise<InspirationCommunityCaseEntry[]> {
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    const timeoutMs = options.timeoutMs ?? INSPIRATION_CHANNEL_VERIFY_TIMEOUT_MS;

    let text: string;
    try {
        const response = await fetchImpl(url, {
            redirect: 'follow',
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(timeoutMs)
        });
        if (!response.ok) {
            // 取消未消费的响应体，连接立刻回到连接池，不必等 GC 才释放
            await response.body?.cancel().catch(() => undefined);
            throw new Error(`HTTP ${response.status}`);
        }
        text = await response.text();
    } catch (error) {
        throw new Error(t('error.channelVerifyFailed', { url, message: toErrorMessage(error) }));
    }

    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch (error) {
        throw new Error(t('error.channelVerifyFailed', { url, message: toErrorMessage(error) }));
    }

    // 与取清单时同一套安全边界：非 https 来源才放行明文 http 下载地址
    let entries: InspirationCommunityCaseEntry[];
    try {
        entries = parseCommunityCatalogDocument(raw, url, {
            allowInsecureDownloadUrl: !/^https:\/\//i.test(url)
        });
    } catch (error) {
        throw new Error(t('error.channelVerifyFailed', { url, message: toErrorMessage(error) }));
    }
    if (entries.length === 0) {
        // 语法合法但一个案例都没有：多半是地址填到了目录页而不是清单文件
        throw new Error(t('error.channelEmpty', { url }));
    }
    return entries;
}
