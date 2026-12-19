import { afterEach, describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { FileTrashApplication } from '../../../main/applications/filetrash/app.js';
import { getGuiApplicationClasses } from '../../../platforms/applications.js';
import { isApplicationVisibleInMenu } from '../../../renderer/utils/application-visibility.js';
import { setRuntimeLocale } from '../../../locale/index.js';

const entrySource = readFileSync(
    new URL('../../../main/applications/filetrash/renderer/entry.js', import.meta.url),
    'utf8'
);
const sidebarSource = readFileSync(new URL('../../../renderer/components/sidebar.js', import.meta.url), 'utf8');
const settingPanelSource = readFileSync(
    new URL('../../../renderer/components/settingpanel.js', import.meta.url),
    'utf8'
);
const mainHtmlSource = readFileSync(new URL('../../../renderer/index.html', import.meta.url), 'utf8');

describe('filetrash application registration', () => {
    const application = new FileTrashApplication();

    afterEach(() => {
        setRuntimeLocale(null);
    });

    test('registers under the filetrash bundle name', () => {
        expect(application.bundleName).toBe('filetrash');
        expect(getGuiApplicationClasses()).toContain(FileTrashApplication);
    });

    test('shows up in the GUI application list', () => {
        expect(application.showIcon).toBe(true);
        expect(isApplicationVisibleInMenu(application.toJSON(), undefined)).toBe(true);
    });

    test('names itself through the per-app dictionary', () => {
        setRuntimeLocale('zh-CN');
        expect(application.getName()).toBe('回收站');

        setRuntimeLocale('en-US');
        expect(application.getName()).toBe('Trash');
    });

    test('restoreEntry rejects missing identifiers instead of touching the trash root', async () => {
        setRuntimeLocale('zh-CN');
        // 失败提示直接进用户可见的结果弹窗，必须走应用词典而不是英文技术信息
        await expect(application.restoreEntry('', '11111111-2222-4333-8444-555555555555', false)).resolves.toEqual({
            restored: false,
            message: '缺少任务或文件标识'
        });
        expect((await application.restoreEntry('task_a', '', false)).restored).toBe(false);
    });

    test('exposes exactly the main-world methods the entry widget calls', () => {
        for (const method of ['listTaskGroups', 'getTaskContext', 'restoreEntry', 'openEntry']) {
            expect(typeof (application as unknown as Record<string, unknown>)[method]).toBe('function');
            expect(entrySource).toContain(`'${method}'`);
        }
    });

    test('getTaskContext 拒绝空 taskId（不触发任务懒加载）', async () => {
        await expect(application.getTaskContext('')).resolves.toBeNull();
    });

    test('失败原因走应用词典而不是英文技术信息', async () => {
        setRuntimeLocale('zh-CN');
        // 非法 uuid 在触碰文件系统前就被拒绝：这里验证的是文案本地化，不是文件操作
        await expect(application.restoreEntry('task_a', 'not-a-uuid', false)).resolves.toEqual({
            restored: false,
            message: '文件标识无效',
            code: 'invalid_uuid'
        });

        await expect(application.openEntry('task_a', 'not-a-uuid')).rejects.toThrow('文件标识无效');
    });
});

describe('filetrash entry points', () => {
    test('the task context menu opens the application focused on that task', () => {
        expect(sidebarSource).toContain("openApplication('filetrash', { focusTaskId: taskId })");
    });

    test('the sandbox settings button opens the application without a focus task', () => {
        expect(settingPanelSource).toContain("openApplication('filetrash')");
    });

    test('the old in-window trash modal is gone', () => {
        expect(mainHtmlSource).not.toContain('trash-floating-window');
    });

    test('the host routes focus/refresh through one ready-aware channel', () => {
        // 打开即刷新（无 focusTaskId 时发 TRASH_REFRESH），定位与刷新共用一条通道；
        // 首屏未就绪时先暂存，收到 APPLICATION_READY 后再发，不依赖固定延迟
        expect(mainHtmlSource).toContain("if (bundleName === 'filetrash')");
        expect(mainHtmlSource).toContain("type: 'TRASH_REFRESH'");
        expect(mainHtmlSource).not.toContain("type: 'TRASH_FOCUS_TASK', taskId: options.focusTaskId");
    });

    test('the entry widget is discoverable by the application host', () => {
        expect(entrySource).toContain("customElements.define('filetrash-entry-widget'");
    });
});
