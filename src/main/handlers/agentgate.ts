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

import type { ChannelEvent, ChannelHandler, ChannelListener, ServerChannel } from '../../utils/channel.js';
import type { AgentGateApplication } from '../applications/agentgate/app.js';
import { ApplicationRegistry } from '../applications/registry.js';
import type { SkillMgrApplication } from '../applications/skillmgr/app.js';
import { Setting } from '../utils/setting.js';

type ChannelSendListener = (event: ChannelEvent, ...args: any[]) => void;

export function registerSkillBlacklistHandlers(channel: ServerChannel): () => void {
    // IPC handler：用户确认后将 skill 加入黑名单（转发到 SkillMgrApplication）
    const onAdd: ChannelSendListener = (
        _event,
        items: Array<{ bundleName: string; skillName: string; reason: string; evidence: string }>
    ) => {
        // 恶意技能检测开关未开启时，拒绝新增黑名单（已有条目仍由 filter 生效）
        const agCfgAdd = Setting.getInstance().getApplicationConfig('agentgate') as any;
        if (agCfgAdd?.maliciousSkillDetection !== true) return;
        const skillmgr = ApplicationRegistry.getApplication('skillmgr') as SkillMgrApplication | undefined;
        skillmgr?.addSkillsToBlacklist(items);
    };

    // IPC handler：清除指定任务的拦截记录（用户忽略时，转发到 SkillMgrApplication）
    const onDismiss: ChannelSendListener = (_event, taskId: string) => {
        const skillmgr = ApplicationRegistry.getApplication('skillmgr') as SkillMgrApplication | undefined;
        skillmgr?.dismissInterceptions(taskId);
    };

    channel.on('skill:blacklist:add', onAdd as ChannelListener);
    channel.on('skill:blacklist:dismiss', onDismiss as ChannelListener);

    return () => {
        channel.removeListener('skill:blacklist:add', onAdd as ChannelListener);
        channel.removeListener('skill:blacklist:dismiss', onDismiss as ChannelListener);
    };
}

export function registerAgentGateHandlers(channel: ServerChannel): () => void {
    // IPC handler：主窗口确认存储清理 → app.cleanupStorage（删除 tool_calls + 清空拦截记录）
    const handler: ChannelHandler = async () => {
        const agApp2 = ApplicationRegistry.getApplication('agentgate') as AgentGateApplication | undefined;
        if (!agApp2) return { status: 'error', message: 'agentgate application not found' };
        try {
            const data = await (agApp2 as any).cleanupStorage();
            return { status: 'ok', data };
        } catch (error) {
            return { status: 'error', message: String(error) };
        }
    };

    channel.handle('agentgate:cleanupStorage', handler);
    return () => {
        channel.removeHandler('agentgate:cleanupStorage');
    };
}
