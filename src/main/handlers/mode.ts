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

import type { ChannelEvent, ChannelHandler, ServerChannel } from '../../utils/channel.js';
import { AgentRegistry } from '../aikernel/agents/registry.js';
import type { PermissionPromptProvider } from '../aikernel/security/permission.js';
import { GlobalState } from '../aikernel/states/global.js';
import { getSupportedModeSnapshot, selectGlobalMode, switchTaskMode } from '../aikernel/task/mode.js';
import { Setting } from '../utils/setting.js';

type ChannelInvokeHandler = (event: ChannelEvent, ...args: any[]) => unknown | Promise<unknown>;

export interface ModeHandlerOptions {
    getCurrentModeId: () => string | null;
    setCurrentModeId: (modeId: string | null) => void;
    getPermissionPromptProvider: () => PermissionPromptProvider;
    getWorkspace?: () => string;
}

export function registerModeHandlers(channel: ServerChannel, handlerOptions: ModeHandlerOptions): () => void {
    const registeredChannels: string[] = [];
    const register = (name: string, handler: ChannelInvokeHandler) => {
        channel.handle(name, handler as ChannelHandler);
        registeredChannels.push(name);
    };
    const resolveWorkspace = () => handlerOptions.getWorkspace?.() ?? Setting.getInstance().getEffectiveWorkspace();
    const taskView = () => GlobalState.getInstance().taskManagerState.taskView;
    // 任务模式变化（含渠道/办公/ACP 等非 GUI 切换路径）转发给渲染端，
    // 让已打开的任务视图实时更新模式指示。
    // Electron 启动时先注册无状态 IPC 再恢复任务状态（GlobalState 延后加载），
    // 这里必须用 onInitialized 延迟订阅，不能在注册时触发 getInstance() 的磁盘加载。
    let unsubscribeTaskModeChanged: (() => void) | undefined;
    const disposeInitialized = GlobalState.onInitialized((globalState) => {
        unsubscribeTaskModeChanged = globalState.taskManagerState.onTaskModeChanged((taskId, modeId) => {
            channel.broadcast('mode:taskModeChanged', taskId, modeId);
        });
    });

    register('mode:getWorkspaceDefaultMode', (_event, workspace?: unknown) => {
        try {
            const target = typeof workspace === 'string' && workspace.length > 0 ? workspace : resolveWorkspace();
            const recorded = taskView().getWorkspaceDefaultMode(target);
            const agentDecl = AgentRegistry.getMainAgent();
            const mode = recorded
                ? agentDecl.supportedModes().find((candidate) => candidate.id === recorded)
                : undefined;
            return { status: 'ok', data: { modeId: mode?.id ?? null } };
        } catch (err) {
            return { status: 'error', message: String(err) };
        }
    });

    register('mode:getSupportedModes', () => {
        try {
            const agentDecl = AgentRegistry.getMainAgent();
            return {
                status: 'ok',
                data: getSupportedModeSnapshot(agentDecl, handlerOptions.getCurrentModeId())
            };
        } catch (err) {
            return { status: 'error', message: String(err) };
        }
    });

    register('mode:setCurrentMode', async (_event, modeId) => {
        try {
            const agentDecl = AgentRegistry.getMainAgent();
            const selection = selectGlobalMode(agentDecl, handlerOptions.getCurrentModeId(), modeId);
            if (selection.status !== 'ok') return selection;

            // 仅更新系统默认模式（影响新任务启动时的初始模式），不再同步所有现有任务。
            // 先保存成功状态，再广播；非法值和重复选择都不产生 changed 事件。
            handlerOptions.setCurrentModeId(selection.modeId);
            if (selection.changed) channel.broadcast('mode:changed', selection.modeId);
            await taskView().setWorkspaceDefaultMode(resolveWorkspace(), selection.modeId);

            return { status: 'ok', data: selection.modeId };
        } catch (err) {
            return { status: 'error', message: String(err) };
        }
    });

    register('mode:setTaskMode', async (_event, taskId: string, modeId: string) => {
        try {
            const globalState = GlobalState.getInstance();
            const task = await globalState.taskManagerState.getTaskAsync(taskId);
            if (!task) {
                return { status: 'error', message: `task ${taskId} not found` };
            }

            const switched = await switchTaskMode(task, modeId, () => handlerOptions.getPermissionPromptProvider());
            if (!switched) {
                return { status: 'error', message: `unknown mode: ${modeId}` };
            }
            await taskView().setWorkspaceDefaultMode(task.getWorkspace() || resolveWorkspace(), modeId);

            return { status: 'ok', data: modeId };
        } catch (err) {
            return { status: 'error', message: String(err) };
        }
    });

    return () => {
        disposeInitialized();
        unsubscribeTaskModeChanged?.();
        for (const name of registeredChannels) {
            channel.removeHandler(name);
        }
    };
}
