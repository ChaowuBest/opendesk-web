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

type ChannelInvokeHandler = (event: ChannelEvent, ...args: any[]) => unknown | Promise<unknown>;

export interface ModeHandlerOptions {
    getCurrentModeId: () => string | null;
    setCurrentModeId: (modeId: string | null) => void;
    getPermissionPromptProvider: () => PermissionPromptProvider;
}

export function registerModeHandlers(channel: ServerChannel, handlerOptions: ModeHandlerOptions): () => void {
    const registeredChannels: string[] = [];
    const register = (name: string, handler: ChannelInvokeHandler) => {
        channel.handle(name, handler as ChannelHandler);
        registeredChannels.push(name);
    };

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

            return { status: 'ok', data: modeId };
        } catch (err) {
            return { status: 'error', message: String(err) };
        }
    });

    return () => {
        for (const name of registeredChannels) {
            channel.removeHandler(name);
        }
    };
}
