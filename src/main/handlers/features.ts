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

import { getFeatureManager } from '../../common/features/manager.js';
import { OPENDESK_FEATURES, resolveFeatureLocalizedText } from '../../common/features/registry.js';
import { getLocale } from '../../locale/index.js';
import type { ServerChannel } from '../../utils/channel.js';

/**
 * features:getState / features:changed 推给渲染进程的状态载荷。
 * 特性清单的展示文案在这里按当前界面语言解析成纯文本，渲染进程无需再关心
 * FeatureLocalizedText 的多语言结构。
 */
export function getFeatureStatePayload() {
    const locale = getLocale();
    return {
        ...getFeatureManager().getSnapshot(),
        features: OPENDESK_FEATURES.map((feature) => ({
            id: feature.id,
            displayName: resolveFeatureLocalizedText(feature.displayName, locale) ?? feature.id,
            description: resolveFeatureLocalizedText(feature.description, locale) ?? ''
        }))
    };
}

export interface FeaturesHandlerOptions {
    onExperimentalFeaturesChanged?: () => void;
}

/** 插件特性禁用状态查询/推送：sidebar 记忆与文件系统图标、agentinput 搜索按钮据此显隐 */
export function registerFeaturesHandlers(channel: ServerChannel, options?: FeaturesHandlerOptions): () => void {
    channel.handle('features:getState', async () => {
        return { status: 'ok', data: getFeatureStatePayload() };
    });

    const broadcast = () => channel.broadcast('features:changed', getFeatureStatePayload());
    let experimentsDisabled = getFeatureManager().isFeatureDisabled('experimental_features');

    // 特性级与应用级禁用都在同一份快照里，两类变化都要推送，否则渲染端的
    // disabledApplications 会停留在启动时的快照（应用入口/iframe/搜索按钮不跟着更新）
    const unsubscribeFeatures = getFeatureManager().onFeaturesChanged(() => {
        broadcast();
        const disabled = getFeatureManager().isFeatureDisabled('experimental_features');
        if (disabled === experimentsDisabled) return;
        experimentsDisabled = disabled;
        options?.onExperimentalFeaturesChanged?.();
    });
    const unsubscribeApplications = getFeatureManager().onApplicationsChanged(broadcast);

    return () => {
        unsubscribeFeatures();
        unsubscribeApplications();
        channel.removeHandler('features:getState');
    };
}
