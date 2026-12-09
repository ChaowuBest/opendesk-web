import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parseHTML } from 'linkedom';
import { enUs } from '../../../locale/en-us.js';

const showConfirmModal = jest.fn(async () => true);
const showInfoModal = jest.fn(async () => undefined);

jest.unstable_mockModule('../../../renderer/components/confirmModal.js', () => ({
    showConfirmModal,
    showInfoModal,
    // 与真实实现同构的轻量转换：转义 HTML 并保留换行
    escapeModalText: (text: string) =>
        text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')
}));

function createTranslate() {
    return (key: string, params?: Record<string, string | number>): string => {
        let text: string = enUs[key] ?? key;
        if (params) {
            for (const [k, v] of Object.entries(params)) {
                text = text.replace(new RegExp(`\\$\\{${k}\\}`, 'g'), String(v));
            }
        }
        return text;
    };
}

describe('task artifacts goal dialog (issue #265 unified fix)', () => {
    let TaskArtifactsGoalController: typeof import('../../../renderer/components/taskartifacts-goal/controller.js').TaskArtifactsGoalController;

    beforeAll(async () => {
        const { window } = parseHTML('<!doctype html><html><body></body></html>');
        Object.assign(globalThis, {
            window,
            document: window.document,
            HTMLElement: window.HTMLElement,
            HTMLButtonElement: window.HTMLButtonElement,
            Element: window.Element,
            Event: window.Event,
            CustomEvent: window.CustomEvent
        });
        (globalThis as any).window.alert = jest.fn();

        ({ TaskArtifactsGoalController } =
            await import('../../../renderer/components/taskartifacts-goal/controller.js'));
    });

    beforeEach(() => {
        showInfoModal.mockClear();
        showInfoModal.mockResolvedValue(undefined);
        showConfirmModal.mockClear();
    });

    function createController() {
        const host = {
            element: document.createElement('div'),
            getShadowRoot: () => null,
            getTaskId: () => 'task-1',
            isTaskRunning: () => false,
            switchToTaskPlan: jest.fn(),
            syncTaskPlanVisibility: jest.fn(),
            renderTaskPlanPanel: jest.fn(),
            translate: createTranslate()
        };
        return { controller: new TaskArtifactsGoalController(host as any), host };
    }

    test('showGoalCreationForm shows the in-page dialog and switches to the plan only after it closes', async () => {
        const { controller, host } = createController();
        controller.setGoalState({ id: 'goal-1', status: 'active', revision: 1, objective: '当前目标' });
        // setGoalState 首次设置 goal 时会自动 switchToTaskPlan，这里只关注 showGoalCreationForm 的时序
        host.switchToTaskPlan.mockClear();

        let resolveDialog: (() => void) | undefined;
        showInfoModal.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    resolveDialog = resolve;
                })
        );

        const creation = controller.showGoalCreationForm();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(showInfoModal).toHaveBeenCalledTimes(1);
        expect(showInfoModal).toHaveBeenCalledWith(
            expect.objectContaining({
                title: 'Goal',
                message: expect.stringContaining('Complete or clear the goal before creating a new one.'),
                confirmText: 'Confirm'
            })
        );
        expect(host.switchToTaskPlan).not.toHaveBeenCalled();

        resolveDialog?.();
        await creation;
        expect(host.switchToTaskPlan).toHaveBeenCalledTimes(1);
        expect((globalThis as any).window.alert).not.toHaveBeenCalled();
    });

    test('showGoalCreationForm opens the creation form directly when no unfinished goal exists', async () => {
        const { controller, host } = createController();
        controller.setGoalState(null);

        await controller.showGoalCreationForm();

        expect(showInfoModal).not.toHaveBeenCalled();
        expect(host.switchToTaskPlan).toHaveBeenCalledTimes(1);
    });

    test('reopening an already visible creation form keeps the draft and does not rebuild the panel', async () => {
        const { controller, host } = createController();
        controller.setGoalState(null);
        host.renderTaskPlanPanel.mockClear();

        await controller.showGoalCreationForm();
        expect(host.renderTaskPlanPanel).toHaveBeenCalledTimes(1);

        // 用户在表单里写下目标后，又点了一次 agentinput 的「创建目标」
        const draft = '把导出流程改成流式';
        (controller as any)._goalCreationObjectiveDraft = draft;
        host.switchToTaskPlan.mockClear();
        host.renderTaskPlanPanel.mockClear();

        await controller.showGoalCreationForm();

        // 面板可见性要保证，但草稿不能被清空、面板不能重建（重建会连输入框内容一起丢）
        expect(host.switchToTaskPlan).toHaveBeenCalledTimes(1);
        expect(host.renderTaskPlanPanel).not.toHaveBeenCalled();
        expect((controller as any)._goalCreationObjectiveDraft).toBe(draft);
    });

    test('goal action 回包直接赋值时会同步失效签名缓存', async () => {
        const activeGoal = { id: 'goal-sig', status: 'active', revision: 1, objective: '原始目标' };
        const paused = { ...activeGoal, status: 'paused', revision: 2 };
        (window as any).taskManagerAPI = { pauseGoal: async () => ({ ok: true, summary: paused }) };

        // 真实按钮路径：点击 pause 后回包 summary 会被直接赋给 _goalState
        const root = document.createElement('div');
        root.attachShadow({ mode: 'open' });
        const button = document.createElement('button');
        button.setAttribute('data-goal-action', 'pause');
        root.shadowRoot!.appendChild(button);

        const host = {
            element: root,
            getShadowRoot: () => root.shadowRoot,
            getTaskId: () => 'task-1',
            isTaskRunning: () => false,
            switchToTaskPlan: jest.fn(),
            syncTaskPlanVisibility: jest.fn(),
            renderTaskPlanPanel: jest.fn(),
            translate: createTranslate()
        };
        const { TaskArtifactsGoalController } =
            await import('../../../renderer/components/taskartifacts-goal/controller.js');
        const ctrl: any = new TaskArtifactsGoalController(host as any);
        ctrl.setGoalState(activeGoal);
        expect(ctrl._lastGoalSignature).toBe(JSON.stringify(activeGoal));

        const clickEvent: any = new window.Event('click', { bubbles: true });
        Object.defineProperty(clickEvent, 'target', { value: button });
        await ctrl._onGoalSectionClick(clickEvent);

        expect(ctrl._goalState.status).toBe('paused');
        // 关键：签名必须失效，否则后续下发与首次相同的内容会被整轮吞掉
        expect(ctrl._lastGoalSignature).toBeUndefined();

        ctrl.setGoalState(activeGoal);
        expect(ctrl._goalState.status).toBe('active');
    });
});
