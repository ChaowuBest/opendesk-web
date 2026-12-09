import { choose } from './helpers/model-form.js';
import { beforeAll, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';

beforeAll(async () => {
    const { window } = parseHTML('<!doctype html><html><body></body></html>');
    Object.assign(globalThis, {
        window,
        document: window.document,
        HTMLElement: window.HTMLElement,
        Event: window.Event,
        customElements: window.customElements
    });
    Object.defineProperty(globalThis, 'navigator', {
        value: { languages: ['en-US'], language: 'en-US' },
        configurable: true
    });
    await import('../../../renderer/components/settingpanel.js');
});

const shells = [
    { kind: 'powershell', path: 'C:/Windows/powershell.exe', sandboxed: false },
    { kind: 'powershell', path: 'C:/Windows/powershell.exe', sandboxed: true },
    { kind: 'bash', path: 'C:/Git/bash.exe', sandboxed: false }
];

function createPanel(config: Record<string, unknown> = {}) {
    const panel = document.createElement('setting-panel') as any;
    panel.currentData = { task_config: config, cli_config: {} };
    panel.supportedShells = shells;
    panel.saveImmediately = jest.fn();
    panel.innerHTML = panel.renderTaskSection();
    panel._bindShellSettingsEvents();
    return panel;
}

test('deduplicates paths and displays the fallback shell with an unchecked sandbox option', () => {
    const panel = createPanel({ shell_path: 'C:/removed.exe', shell_sandboxed: true });
    expect(panel.querySelectorAll('#task-shell-path-options [role="option"]')).toHaveLength(2);
    expect(panel.querySelector('#task-shell-path').getAttribute('value')).toBe(shells[0].path);
    expect(panel.querySelector('#task-shell-sandboxed').hasAttribute('checked')).toBe(false);
    expect(panel.textContent).not.toContain('sp.task.terminal.');
    expect(panel.querySelectorAll('.sp-section')).toHaveLength(3);
    const titles = Array.from(panel.querySelectorAll('.sp-section > h2.sp-section-title')).map((h: any) =>
        h.textContent.trim()
    );
    expect(titles).toEqual(['Harness Settings', 'Interaction Settings', 'Terminal Settings']);
});

test('interaction section holds task naming and the interaction timeout', () => {
    const panel = createPanel({ generate_taskname: false, interaction_timeout_sec: 45 });
    const section = panel.querySelectorAll('.sp-section')[1];

    // 新 section 只放两项：任务自动命名（从 Harness 设置挪下来）与用户交互超时
    expect(section.textContent).toContain('Auto-generate task names');
    expect(section.textContent).toContain('User interaction timeout');
    expect(section.textContent).not.toContain('Auto-retry on LLM request failure');
    expect(section.querySelector('#task-generate-taskname-toggle').hasAttribute('checked')).toBe(false);

    const timeout = section.querySelector('#task-interaction-timeout-input');
    expect(timeout.getAttribute('value')).toBe('45');
    expect(timeout.getAttribute('min')).toBe('1');
    expect(timeout.getAttribute('max')).toBe('86400');

    // Harness 设置里不再保留任务自动命名
    expect(panel.querySelectorAll('.sp-section')[0].querySelector('#task-generate-taskname-toggle')).toBeNull();
});

test('interaction timeout falls back to 300 seconds and keeps out-of-range values out of the field', () => {
    expect(createPanel().querySelector('#task-interaction-timeout-input').getAttribute('value')).toBe('300');

    // 手工改坏的配置不能让输入框显示越界值：回显时按合法范围归一
    expect(
        createPanel({ interaction_timeout_sec: 0 })
            .querySelector('#task-interaction-timeout-input')
            .getAttribute('value')
    ).toBe('300');
    expect(
        createPanel({ interaction_timeout_sec: 1.5 })
            .querySelector('#task-interaction-timeout-input')
            .getAttribute('value')
    ).toBe('300');
    expect(
        createPanel({ interaction_timeout_sec: 86400 })
            .querySelector('#task-interaction-timeout-input')
            .getAttribute('value')
    ).toBe('86400');
});

test('keeps the validation message visible after consecutive invalid timeout edits', () => {
    const panel = createPanel({ interaction_timeout_sec: 45 });
    panel.setUpEventListeners();
    const timeout = panel.querySelector('#task-interaction-timeout-input');
    for (const value of ['0', '86401']) {
        timeout.value = value;
        timeout.dispatchEvent(new Event('input'));
        timeout.dispatchEvent(new Event('change'));
        expect(panel.querySelector('.od-sp-field-error')?.textContent).toContain('Enter an integer');
        expect(timeout.value).toBe('45');
    }
    expect(panel.saveImmediately).not.toHaveBeenCalled();
    timeout.value = '120';
    timeout.dispatchEvent(new Event('input'));
    timeout.dispatchEvent(new Event('change'));
    expect(panel.querySelector('.od-sp-field-error')).toBeNull();
    expect(panel.currentData.task_config.interaction_timeout_sec).toBe(120);
    expect(panel.saveImmediately).toHaveBeenCalledTimes(1);
});

test('saves both path and sandbox flag, then hides sandbox when switching to bash', () => {
    const panel = createPanel();
    const checkbox = panel.querySelector('#task-shell-sandboxed');
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));
    expect(panel.currentData.task_config).toEqual({ shell_path: shells[0].path, shell_sandboxed: true });
    const select = panel.querySelector('#task-shell-path');
    choose(select, shells[2].path);
    expect(panel.currentData.task_config).toEqual({ shell_path: shells[2].path, shell_sandboxed: false });
    expect(panel.querySelector('#task-shell-sandboxed')).toBeNull();
    expect(panel.saveImmediately).toHaveBeenCalledTimes(2);
});

test('macOS and Linux pwsh has no sandbox checkbox, and empty discovery disables the select', () => {
    const panel = createPanel();
    panel.supportedShells = [{ kind: 'powershell', path: '/usr/local/bin/pwsh', sandboxed: false }];
    panel.innerHTML = panel.renderTaskSection();
    expect(panel.querySelector('#task-shell-sandboxed')).toBeNull();
    panel.supportedShells = [];
    panel.innerHTML = panel.renderTaskSection();
    expect(panel.querySelector('#task-shell-path').hasAttribute('disabled')).toBe(true);
    expect(panel.querySelector('#task-shell-sandboxed')).toBeNull();
});

test('escapes executable paths in option values and labels', () => {
    const panel = createPanel();
    const path = 'C:/tools/<pwsh>&"/pwsh.exe';
    panel.supportedShells = [{ kind: 'powershell', path, sandboxed: false }];
    panel.innerHTML = panel.renderTaskSection();
    expect(panel.querySelector('#task-shell-path').getAttribute('value')).toBe(path);
    expect(panel.querySelector('[role="option"]').textContent).toBe(`powershell — ${path}`);
    expect(panel.querySelector('pwsh')).toBeNull();
});

test('recycle bin option appears only under an enabled sandbox and saves its flag', () => {
    // 未启用沙箱：不渲染回收站选项
    const off = createPanel({ shell_path: shells[0].path, shell_sandboxed: false });
    expect(off.querySelector('#task-shell-del-to-trash')).toBeNull();

    // 启用沙箱：渲染回收站选项，默认未勾选
    const on = createPanel({ shell_path: shells[0].path, shell_sandboxed: true });
    const trash = on.querySelector('#task-shell-del-to-trash');
    expect(trash).not.toBeNull();
    expect(trash.hasAttribute('checked')).toBe(false);

    // 勾选后保存偏好，且沙箱保持启用
    trash.checked = true;
    trash.dispatchEvent(new Event('change'));
    expect(on.currentData.task_config).toEqual({
        shell_path: shells[0].path,
        shell_sandboxed: true,
        shell_sandbox_del_to_trash: true
    });
    expect(on.saveImmediately).toHaveBeenCalledTimes(1);

    // 已有偏好时渲染为勾选状态
    const remembered = createPanel({
        shell_path: shells[0].path,
        shell_sandboxed: true,
        shell_sandbox_del_to_trash: true
    });
    expect(remembered.querySelector('#task-shell-del-to-trash').hasAttribute('checked')).toBe(true);
});

test('turning the sandbox off hides the recycle bin option but keeps the preference', () => {
    const panel = createPanel({ shell_path: shells[0].path, shell_sandboxed: true, shell_sandbox_del_to_trash: true });
    const sandbox = panel.querySelector('#task-shell-sandboxed');
    sandbox.checked = false;
    sandbox.dispatchEvent(new Event('change'));
    expect(panel.currentData.task_config).toEqual({
        shell_path: shells[0].path,
        shell_sandboxed: false,
        shell_sandbox_del_to_trash: true
    });
    expect(panel.querySelector('#task-shell-del-to-trash')).toBeNull();
});

test('switching to bash hides the recycle bin option together with the sandbox', () => {
    const panel = createPanel({ shell_path: shells[0].path, shell_sandboxed: true, shell_sandbox_del_to_trash: true });
    const select = panel.querySelector('#task-shell-path');
    choose(select, shells[2].path);
    expect(panel.currentData.task_config).toEqual({
        shell_path: shells[2].path,
        shell_sandboxed: false,
        shell_sandbox_del_to_trash: true
    });
    expect(panel.querySelector('#task-shell-del-to-trash')).toBeNull();
    expect(panel.querySelector('#task-shell-sandboxed')).toBeNull();
});
