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
 * 「仓库设置」页签里的灵感社区来源管理面板（inspiration-channel-settings）。
 *
 * 管理灵感社区来源：每个启用的来源在「灵感」页是一个独立的清单页签。面板行为（启停只改
 * 一行、增删改只重画列表、添加/编辑时由主进程联网校验清单）与测评集/插件仓库面板完全一致，
 * 因此共用 `RegistryChannelSettings`，这里只声明差异：应用是 inspiration、变更事件是
 * channelsChanged（仓库面板广播的是 registriesChanged）。
 */

import { RegistryChannelSettings } from './registryChannelSettings.js';

class InspirationChannelSettings extends RegistryChannelSettings {}

InspirationChannelSettings.registryChannelConfig = {
    app: 'inspiration',
    i18n: 'sp.inspirationChannel',
    logTag: 'inspiration-channel-settings',
    styleId: 'od-inspiration-channel-style',
    /** 样式类名前缀：与仓库设置面板（sp-bm / sp-pc）同挂设置界面，样式全局生效，必须各自带前缀 */
    cssPrefix: 'sp-ic',
    icon: 'fa-lightbulb',
    dom: {
        addButton: 'inspiration-channel-add-btn',
        nameInput: 'od-ic-channel-name',
        urlInput: 'od-ic-channel-url'
    },
    api: {
        list: 'listConfiguredInspirationChannels',
        add: 'addInspirationChannel',
        update: 'updateInspirationChannel',
        remove: 'deleteInspirationChannel',
        setEnabled: 'setInspirationChannelEnabled'
    },
    /** 灵感应用广播的渠道变更事件名（见 app.ts 的 emitEvent('channelsChanged')） */
    changeEvent: 'channelsChanged'
};

if (!customElements.get('inspiration-channel-settings')) {
    customElements.define('inspiration-channel-settings', InspirationChannelSettings);
}
