import { describe, expect, test } from '@jest/globals';
import { getRendererSettings, getSettingsForSave } from '../../../main/applications/settings/renderer-snapshot.js';

describe('实验功能的生效设置', () => {
    const preferences = {
        account: true,
        immersive_desktop: true,
        builtin_terminal: false,
        applications: { demo: true }
    };
    const stored = { debug: { experimental_features: preferences }, locale: 'zh-CN' };

    test('应用用原来的开关即可识别关闭，解除裁剪后仍使用保存的偏好', () => {
        const trimmed = getRendererSettings(stored, true);
        expect(trimmed.debug.experimental_features).toEqual({
            account: false,
            immersive_desktop: false,
            builtin_terminal: false,
            applications: { demo: false }
        });
        expect(getRendererSettings(stored, false)).toBe(stored);
        expect(stored.debug.experimental_features.applications.demo).toBe(true);
    });

    test('裁剪时读出的配置在解除后写回也保留最新偏好', () => {
        const edited = { ...getRendererSettings(stored, true), locale: 'en-US' };
        const latest = { debug: { experimental_features: { ...preferences, account: false } } };
        expect(getSettingsForSave(edited, latest)).toEqual({ ...latest, locale: 'en-US' });
        expect(getSettingsForSave(stored, latest)).toBe(stored);
    });
});
