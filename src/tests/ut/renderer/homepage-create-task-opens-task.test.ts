// 回归：主页输入框发送首条消息时，createTask 返回的是 taskId 字符串（main 进程
// taskManager:createTask 的 data 就是裸字符串）。此前错误地写成 task.task_id，
// 对字符串取属性得到 undefined，导致 openTask(undefined) 创建 task_id="undefined"
// 的 task-view，getFullTask 报 "task undefined not found"，界面卡在 loading 白屏。
import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { EventEmitter } from 'node:events';
import { getRendererSettings } from '../../../main/applications/settings/renderer-snapshot.js';
import { createSettingChangedDispatcher } from '../../../renderer/settingChangedSubscription.js';
import { taskInitialSubmissions } from '../../../renderer/utils/task-initial-submissions.js';

const newTaskId = 'task_new_123';

describe('homepage first-message creates and opens task', () => {
    let openTaskMock: ReturnType<typeof jest.fn>;
    let submitMessageMock: ReturnType<typeof jest.fn>;
    let createTaskMock: ReturnType<typeof jest.fn>;

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            Element: window.Element,
            CustomEvent: window.CustomEvent,
            Event: window.Event,
            customElements: window.customElements,
            getComputedStyle: () => ({ marginTop: '0px', marginBottom: '0px' }),
            requestAnimationFrame: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0),
            MutationObserver: class {
                observe() {}
                disconnect() {}
            },
            ResizeObserver: class {
                observe() {}
                disconnect() {}
                unobserve() {}
            },
            localStorage: {
                getItem: () => null,
                setItem: () => undefined,
                removeItem: () => undefined
            }
        });
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            writable: true,
            value: { language: 'zh-CN', languages: ['zh-CN'] }
        });
        (window as any).matchMedia = () => ({ matches: true });
        (window as any).settingAPI = {
            loadSettingObject: async () => ({ locale: 'en-US' }),
            onSettingChanged: () => () => undefined
        };
        (window as any).workspaceAPI = {
            getEffectiveWorkspace: async () => '/tmp/ws',
            getRecentWorkspaces: async () => []
        };
        (window as any).applicationRegistryAPI = {
            getApplicationList: async () => [],
            call: async () => undefined,
            subscribeEvent: async () => () => undefined
        };
        createTaskMock = jest.fn(async () => newTaskId);
        submitMessageMock = jest.fn(async () => undefined);
        (window as any).taskManagerAPI = {
            createTask: createTaskMock,
            submitMessage: submitMessageMock
        };
        openTaskMock = jest.fn();
        (window as any).globalControlAPI = {
            openTask: openTaskMock,
            openHomePage: jest.fn()
        };
        // homepage 的模板中使用 <agent-input>，测试环境无需其真实实现，
        // 用空注册抢占 define，避免 homepage 之外的组件注册报错
        const realDefine = window.customElements.define.bind(window.customElements);
        (window.customElements as any).define = (name: string, ctor: any, opts?: any) => {
            if (window.customElements.get(name)) return;
            realDefine(name, ctor, opts);
        };
        await import('../../../renderer/components/homepage.js');
    });

    beforeEach(() => {
        document.body.innerHTML = '';
        openTaskMock.mockReset();
        submitMessageMock.mockReset();
        submitMessageMock.mockImplementation(async () => undefined);
        createTaskMock.mockClear();
    });

    test('主页在裁剪后首次加载、解除裁剪和手动关闭时按生效设置显示入口', async () => {
        const originalAPI = window.settingAPI;
        const ipc = new EventEmitter();
        const dispatcher = createSettingChangedDispatcher(ipc);
        const data = { debug: { experimental_features: { immersive_desktop: true } } };
        window.settingAPI = {
            ...originalAPI,
            loadSettingObject: async () => getRendererSettings(data, true),
            onSettingChanged: (callback) => dispatcher.subscribe((value) => callback(value as LoadedSettingObject))
        };
        const page = document.createElement('home-page');
        try {
            document.body.appendChild(page);
            await new Promise((resolve) => setTimeout(resolve, 0));
            const entry = page.querySelector<HTMLElement>('#hp-immersive-entry')!;
            expect(entry.hidden).toBe(true);
            ipc.emit('setting:changed', {}, getRendererSettings(data, false));
            expect(entry.hidden).toBe(false);
            ipc.emit('setting:changed', {}, getRendererSettings(data, true));
            expect(entry.hidden).toBe(true);
            data.debug.experimental_features.immersive_desktop = false;
            ipc.emit('setting:changed', {}, getRendererSettings(data, true));
            ipc.emit('setting:changed', {}, getRendererSettings(data, false));
            expect(entry.hidden).toBe(true);
        } finally {
            page.remove();
            window.settingAPI = originalAPI;
        }
    });

    test('发送首条消息后 openTask 收到 createTask 返回的 taskId 本身', async () => {
        const page = document.createElement('home-page');
        document.body.appendChild(page);
        await new Promise((resolve) => setTimeout(resolve, 0));

        const agentInput = page.querySelector('#agent-input-main') as HTMLElement;
        expect(agentInput).not.toBeNull();

        const submitDetail = { message: '帮我创建一个 demo 项目' };
        agentInput.dispatchEvent(new CustomEvent('submit', { detail: submitDetail }));
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(createTaskMock).toHaveBeenCalledTimes(1);
        expect(submitMessageMock).toHaveBeenCalledWith(newTaskId, {
            ...submitDetail,
            submissionId: expect.any(String)
        });
        expect(openTaskMock).toHaveBeenCalledTimes(1);
        expect(openTaskMock).toHaveBeenCalledWith(newTaskId);
    });

    test('先打开任务视图再提交消息，点击不再被 submitMessage 阻塞', async () => {
        // submitMessage 在主进程要构建工具集与 system prompt，实测 100ms 以上。
        // 若它排在 openTask 之前，点击后会出现一段没有任何界面反馈的空窗。
        const callOrder: string[] = [];
        let pendingWhenOpened = false;
        openTaskMock.mockImplementationOnce(() => {
            callOrder.push('openTask');
            pendingWhenOpened = taskInitialSubmissions.has(newTaskId);
        });
        // 让 submitMessage 迟迟不返回：openTask 仍必须先发生
        let resolveSubmit: (() => void) | undefined;
        submitMessageMock.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    callOrder.push('submitMessage');
                    resolveSubmit = resolve;
                })
        );

        const page = document.createElement('home-page');
        document.body.appendChild(page);
        await new Promise((resolve) => setTimeout(resolve, 0));

        const agentInput = page.querySelector('#agent-input-main') as HTMLElement;
        agentInput.dispatchEvent(new CustomEvent('submit', { detail: { message: '慢提交' } }));
        await new Promise((resolve) => setTimeout(resolve, 0));

        // 提交尚未完成，但任务视图已经打开
        expect(callOrder).toEqual(['openTask', 'submitMessage']);
        expect(resolveSubmit).toBeDefined();
        expect(pendingWhenOpened).toBe(true);

        resolveSubmit?.();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(taskInitialSubmissions.has(newTaskId)).toBe(false);
    });

    test('创建任务失败后重试，创建成功后只重试该任务的发送', async () => {
        createTaskMock.mockImplementationOnce(async () => {
            throw new Error('create failed');
        });
        submitMessageMock.mockImplementationOnce(async () => {
            throw new Error('send failed');
        });
        const page = document.createElement('home-page');
        document.body.appendChild(page);
        await new Promise((resolve) => setTimeout(resolve, 0));

        let submission: Promise<boolean> | undefined;
        const submit = new CustomEvent('submit', { detail: { message: '重试' } });
        Object.assign(submit, { respondWith: (result: Promise<boolean>) => (submission = result) });
        page.querySelector('#agent-input-main')!.dispatchEvent(submit);
        await expect(submission).resolves.toBe(true);

        expect(createTaskMock).toHaveBeenCalledTimes(2);
        expect(createTaskMock.mock.calls[0]).toEqual(createTaskMock.mock.calls[1]);
        expect(createTaskMock.mock.calls[0][0]).toMatchObject({ creationId: expect.any(String) });
        expect(openTaskMock).toHaveBeenCalledTimes(1);
        expect(submitMessageMock).toHaveBeenCalledTimes(2);
    });

    test('submitMessage 失败时给出用户可见的错误提示', async () => {
        const sendNotificationMock = jest.fn(async () => undefined);
        (window as any).notificationAPI = { sendNotification: sendNotificationMock };
        submitMessageMock.mockImplementation(async () => {
            throw new Error('boom');
        });

        const page = document.createElement('home-page');
        document.body.appendChild(page);
        await new Promise((resolve) => setTimeout(resolve, 0));

        const agentInput = page.querySelector('#agent-input-main') as HTMLElement;
        let submission: Promise<boolean> | undefined;
        const submit = new CustomEvent('submit', { detail: { message: '会失败' } });
        Object.assign(submit, { respondWith: (result: Promise<boolean>) => (submission = result) });
        agentInput.dispatchEvent(submit);
        await expect(submission).resolves.toBe(false);

        expect(createTaskMock).toHaveBeenCalledTimes(1);
        expect(submitMessageMock).toHaveBeenCalledTimes(4);
        expect(sendNotificationMock).toHaveBeenCalledTimes(1);
        expect(sendNotificationMock).toHaveBeenCalledWith(
            'error',
            'Send failed',
            'Could not send the message to the task',
            'boom'
        );
        // 失败也不能让任务视图停留在未打开状态
        expect(openTaskMock).toHaveBeenCalledWith(newTaskId);
        expect(taskInitialSubmissions.has(newTaskId)).toBe(false);
    });
});
