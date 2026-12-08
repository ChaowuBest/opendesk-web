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

interface SettingsWithExperiments {
    debug?: { experimental_features?: Record<string, boolean | Record<string, boolean>> };
}

export function getRendererSettings<T extends SettingsWithExperiments>(settings: T, experimentsDisabled: boolean) {
    const preferences = settings.debug?.experimental_features;
    if (!experimentsDisabled || !preferences) return settings;
    const disabled: Record<string, false | Record<string, false>> = {};
    for (const [key, value] of Object.entries(preferences)) {
        disabled[key] =
            typeof value === 'boolean' ? false : Object.fromEntries(Object.keys(value).map((name) => [name, false]));
    }
    return {
        ...settings,
        experimental_features_masked: true,
        debug: { ...settings.debug, experimental_features: disabled }
    };
}

/** 读改写可能跨过插件卸载。标记随快照经过 IPC，保存时用当前持久化偏好替换临时值。 */
export function getSettingsForSave(input: unknown, stored: SettingsWithExperiments): unknown {
    if (
        !input ||
        typeof input !== 'object' ||
        !('experimental_features_masked' in input) ||
        input.experimental_features_masked !== true ||
        !('debug' in input) ||
        !input.debug ||
        typeof input.debug !== 'object' ||
        Array.isArray(input.debug)
    )
        return input;
    const { experimental_features_masked: _masked, ...settings } = input;
    return { ...settings, debug: { ...input.debug, experimental_features: stored.debug?.experimental_features } };
}
