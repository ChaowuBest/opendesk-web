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

import { z } from 'zod';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { BaseApplication, type EventDecl } from '../base.js';
import { getPlatform } from '../../../platforms/base.js';
import { Setting } from '../../utils/setting.js';
import { logger } from '../../utils/logger.js';
import { toErrorMessage } from '../../../common/utils/error.js';
import { t } from './locale/main.js';
import { customCommunityChannelCacheFile, resetCommunityCatalogCache } from './community.js';
import {
    assertInspirationChannelNameAvailable,
    assertInspirationChannelUrlAvailable,
    fetchInspirationChannelCatalog,
    listPluginInspirationChannels,
    MAX_INSPIRATION_CHANNELS,
    normalizeInspirationChannelName,
    normalizeInspirationChannelUrl,
    normalizeInspirationChannels,
    OFFICIAL_INSPIRATION_CHANNEL_ID,
    type InspirationChannel,
    type InspirationChannelView
} from './channels.js';

/** 单个灵感社区来源的配置形状；官方来源只有 isEnabled 会被采用 */
const InspirationChannelSchema = z.object({
    id: z.string().default(''),
    name: z.string().default(''),
    url: z.string().default(''),
    isEnabled: z.boolean().default(true)
});

const InspirationConfigSchema = z.object({
    channels: z.array(InspirationChannelSchema).default([]).describe('灵感社区来源（渠道）')
});

/**
 * inspiration 应用在应用注册表里的入口。
 *
 * 注册进 ApplicationRegistry 是为了让设置面板的「灵感社区」管理走统一的
 * callMainWorld 反射通道（见 renderer/components/registryChannelSettings.js），
 * 以及让 `applications.inspiration.channels` 配置接上 zod 校验与
 * 「配置变更 → onConfigChanged」回调。灵感页本身的侧边栏入口由 sidebar
 * 手工挂载，所以这里 showIcon 传 false，避免注册表给它再发一个重复入口。
 */
export class InspirationApplication extends BaseApplication {
    static bundleName = 'inspiration';

    constructor() {
        super('inspiration', /* showIcon */ false);
    }

    getName(): string {
        return t('app.name');
    }

    static getConfigSchema(): z.ZodObject<any> {
        return InspirationConfigSchema;
    }

    async getSupportedEvents(): Promise<EventDecl[]> {
        return [{ eventName: 'channelsChanged', eventDescription: t('app.event.channelsChanged') }];
    }

    /**
     * 来源配置变更（新增 / 删除 / 改名 / 启停）后丢弃清单内存缓存并广播
     * channelsChanged，让打开着的灵感页按最新来源重新加载页签。
     *
     * 由 Setting.setData 触发（见 commitChannels），所以这里拿到的一定是最新配置。
     */
    override onConfigChanged(): void {
        super.onConfigChanged();
        // 内存缓存按「地址 + 缓存文件」作 key，来源删掉后 key 不会再被查到；
        // 这里主动清一遍，避免禁用/删除的来源在 TTL 内继续占着缓存
        resetCommunityCatalogCache();
        void this.emitEvent('channelsChanged').catch(() => undefined);
    }

    // ── 灵感社区来源（设置界面 → 灵感社区） ───────────────────────────────

    /** 灵感页可浏览的来源，官方来源排第一，插件仓库随插件生命周期变化。 */
    async listInspirationChannels(): Promise<InspirationChannelView[]> {
        return [...this.resolveChannels(), ...listPluginInspirationChannels()].map((channel) =>
            this.toChannelView(channel)
        );
    }

    /** 仓库设置仅管理用户配置中的来源。 */
    async listConfiguredInspirationChannels(): Promise<InspirationChannelView[]> {
        return this.resolveChannels().map((channel) => this.toChannelView(channel));
    }

    /**
     * 新增来源：先校验输入、再联网验证清单确实可解析，最后才落配置。
     *
     * 验证放在主进程（而不是设置界面）里做，是为了保证「配置里存在的来源一定验证过」，
     * 并且能复用主进程的代理设置。
     *
     * @returns 变更后的完整来源列表，便于界面就地重绘
     */
    async addInspirationChannel(input: { name?: unknown; url?: unknown }): Promise<InspirationChannelView[]> {
        const name = normalizeInspirationChannelName(input?.name);
        const url = normalizeInspirationChannelUrl(input?.url);
        // 联网校验最长要等十几秒，期间配置可能已被别的窗口改过；先校验一次是为了把明显的
        // 错误立刻回给用户，校验后再按最新配置校验一遍才落盘。
        this.assertChannelAddable(this.resolveChannels(), name, url);
        await fetchInspirationChannelCatalog(url, { fetchImpl: this.platformFetch() });

        const channels = this.resolveChannels();
        this.assertChannelAddable(channels, name, url);
        const next: InspirationChannel[] = [...channels, { id: `channel-${randomUUID()}`, name, url, isEnabled: true }];
        this.commitChannels(next);
        return next.map((channel) => this.toChannelView(channel));
    }

    /** 编辑来源：同样先联网验证；官方来源不可编辑 */
    async updateInspirationChannel(
        id: string,
        input: { name?: unknown; url?: unknown }
    ): Promise<InspirationChannelView[]> {
        const name = normalizeInspirationChannelName(input?.name);
        const url = normalizeInspirationChannelUrl(input?.url);
        const before = this.resolveChannels();
        this.requireEditableChannel(before, id);
        this.assertChannelFree(before, name, url, id);
        await fetchInspirationChannelCatalog(url, { fetchImpl: this.platformFetch() });

        // 同样按最新配置重来一遍：验证期间这条来源可能已经被删除
        const channels = this.resolveChannels();
        const target = this.requireEditableChannel(channels, id);
        this.assertChannelFree(channels, name, url, id);
        const next = channels.map((channel) => (channel.id === target.id ? { ...channel, name, url } : channel));
        this.commitChannels(next);
        // 地址变了：旧地址的清单缓存不会再被用到，顺手删掉，别在数据目录里越堆越多
        if (url !== target.url) this.dropChannelCache(target);
        return next.map((channel) => this.toChannelView(channel));
    }

    /** 删除来源；官方来源不可删除 */
    async deleteInspirationChannel(id: string): Promise<InspirationChannelView[]> {
        const channels = this.resolveChannels();
        const target = this.requireEditableChannel(channels, id);
        const next = channels.filter((channel) => channel.id !== target.id);
        this.commitChannels(next);
        this.dropChannelCache(target);
        return next.map((channel) => this.toChannelView(channel));
    }

    /** 启用 / 禁用来源：官方来源也允许禁用（禁用后灵感页不再显示它的页签） */
    async setInspirationChannelEnabled(id: string, isEnabled: boolean): Promise<void> {
        const channels = this.resolveChannels();
        if (!channels.some((channel) => channel.id === id)) {
            throw new Error(t('error.channelNotFound'));
        }
        const enabled = isEnabled === true;
        const next = channels.map((channel) => (channel.id === id ? { ...channel, isEnabled: enabled } : channel));
        this.commitChannels(next);
    }

    // ── 灵感社区来源的内部实现 ───────────────────────────────────────────

    /** 按当前配置解析出来源列表（官方来源 + 用户来源） */
    private resolveChannels(): InspirationChannel[] {
        const config = this.getConfig() as { channels?: unknown } | undefined;
        return normalizeInspirationChannels(config?.channels);
    }

    private toChannelView(channel: InspirationChannel): InspirationChannelView {
        const isDefault = channel.id === OFFICIAL_INSPIRATION_CHANNEL_ID;
        return {
            id: channel.id,
            name: isDefault ? t('channel.officialName') : channel.name,
            url: channel.url,
            isEnabled: channel.isEnabled,
            isDefault
        };
    }

    /** 取一个可以改/删的来源（官方来源只能启停）；不存在或不可改时抛错 */
    private requireEditableChannel(channels: readonly InspirationChannel[], id: string): InspirationChannel {
        const target = channels.find((channel) => channel.id === id);
        if (!target) {
            throw new Error(t('error.channelNotFound'));
        }
        if (target.id === OFFICIAL_INSPIRATION_CHANNEL_ID) {
            throw new Error(t('error.channelDefaultReadonly'));
        }
        return target;
    }

    /** 名字与地址没有和别的来源撞车；`exceptId` 是正在编辑的那条，允许保留自身取值 */
    private assertChannelFree(
        channels: readonly InspirationChannel[],
        name: string,
        url: string,
        exceptId?: string
    ): void {
        assertInspirationChannelNameAvailable(channels, name, t('channel.officialName'), exceptId);
        assertInspirationChannelUrlAvailable(channels, url, exceptId);
    }

    /** 新增来源的写前校验：自定义来源数量没超限，且名字与地址不与他人冲突 */
    private assertChannelAddable(channels: readonly InspirationChannel[], name: string, url: string): void {
        const customCount = channels.filter((channel) => channel.id !== OFFICIAL_INSPIRATION_CHANNEL_ID).length;
        if (customCount >= MAX_INSPIRATION_CHANNELS) {
            throw new Error(t('error.channelLimit', { count: MAX_INSPIRATION_CHANNELS }));
        }
        this.assertChannelFree(channels, name, url);
    }

    /** 请求实现：走平台 fetch 以继承代理设置（清单拉取与联网校验都用它） */
    private platformFetch(): typeof fetch {
        return (input, init) => {
            const request = typeof input === 'string' || input instanceof URL ? input : input.url;
            return getPlatform().fetch(request, init);
        };
    }

    /**
     * 把来源列表写回应用配置。
     *
     * 走 Setting.setData（而不是 BaseApplication.setConfig）是必须的：只有 setData 会
     * 比对新旧应用配置并触发 onConfigChanged，灵感页与内存缓存才能立刻跟着变。
     * 深拷贝则是为了避免「改的就是当前配置对象」导致比对失效。
     */
    private commitChannels(channels: InspirationChannel[]): void {
        const setting = Setting.getInstance();
        const data = JSON.parse(JSON.stringify(setting.getData())) as {
            applications?: Record<string, unknown>;
        };
        const applications = { ...(data.applications ?? {}) };
        applications[this.bundleName] = {
            ...((applications[this.bundleName] as Record<string, unknown> | undefined) ?? {}),
            channels
        };
        data.applications = applications;
        setting.setData(data);
    }

    private dropChannelCache(channel: InspirationChannel): void {
        if (channel.id === OFFICIAL_INSPIRATION_CHANNEL_ID) return;
        const cacheFile = customCommunityChannelCacheFile(this.getDataDirectory(), channel.id, channel.url);
        try {
            fs.rmSync(cacheFile, { force: true });
        } catch (error) {
            logger.warn(`[inspiration] failed to remove catalog cache ${cacheFile}: ${toErrorMessage(error)}`);
        }
    }
}
