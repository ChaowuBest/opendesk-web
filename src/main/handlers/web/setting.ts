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
import { fileURLToPath } from 'node:url';
import { getLocale } from '../../../locale/index.js';
import { getLocalePackStore } from '../../../locale/packs.js';
import type { ServerChannel } from '../../../utils/channel.js';
import { Setting } from '../../utils/setting.js';
import { rendererSettingsSnapshot } from '../setting.js';

let cachedPackageVersion: string | undefined;

function readPackageVersion(): string {
    if (cachedPackageVersion !== undefined) return cachedPackageVersion;
    try {
        const pkgPath = fileURLToPath(new URL('../../../../package.json', import.meta.url));
        const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: unknown };
        cachedPackageVersion = typeof raw.version === 'string' ? raw.version : '0.0.0';
    } catch {
        cachedPackageVersion = '0.0.0';
    }
    return cachedPackageVersion;
}

export function registerWebSettingExtras(channel: ServerChannel): () => void {
    let lastBroadcastResolvedLocale: string | undefined = getLocale();

    const broadcastSettingChanged = () => {
        const updatedData = rendererSettingsSnapshot();
        if (lastBroadcastResolvedLocale !== updatedData.resolved_locale) {
            lastBroadcastResolvedLocale = updatedData.resolved_locale;
            channel.broadcast('locale:packsChanged', getLocalePackStore().getSlimSnapshot(getLocale()));
        }
        channel.broadcast('setting:changed', updatedData);
    };

    const afterSetDataCallback = () => {
        broadcastSettingChanged();
    };
    Setting.afterSetDataCallbacks.push(afterSetDataCallback);

    const unsubscribeLocalePacks = getLocalePackStore().subscribe(() => {
        channel.broadcast('locale:packsChanged', getLocalePackStore().getSlimSnapshot(getLocale()));
    });

    channel.handle('setting:getAppVersion', () => ({ status: 'ok', data: readPackageVersion() }));

    return () => {
        const index = Setting.afterSetDataCallbacks.indexOf(afterSetDataCallback);
        if (index >= 0) {
            Setting.afterSetDataCallbacks.splice(index, 1);
        }
        unsubscribeLocalePacks();
        channel.removeHandler('setting:getAppVersion');
    };
}
