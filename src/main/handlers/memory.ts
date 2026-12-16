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

import { getFeatureManager } from '../../common/features/manager.js';
import { t } from '../../locale/index.js';
import type { ChannelEvent, ChannelHandler, ServerChannel } from '../../utils/channel.js';
import { FactorialMemoryStore } from '../aikernel/memory/store.js';
import { readUserPortrait, writeUserPortrait } from '../aikernel/memory/user_portrait.js';
import { Setting } from '../utils/setting.js';

type ChannelInvokeHandler = (event: ChannelEvent, ...args: any[]) => unknown | Promise<unknown>;

export function registerMemoryHandlers(channel: ServerChannel): () => void {
    const registeredChannels: string[] = [];
    // 记忆特性被插件禁用（ctx.features.disableFeature('memory')）时记忆相关 IPC 一律不可用：
    // 侧栏入口已经隐藏，这里堵住渲染进程的旁路调用，避免继续读写记忆数据。
    const handleMemoryIPC = (name: string, handler: ChannelInvokeHandler) => {
        const wrapped: ChannelHandler = async (event, ...args) => {
            if (getFeatureManager().isFeatureDisabled('memory')) {
                return { status: 'error', message: t('feature.memory.disabled') };
            }
            return handler(event, ...args);
        };
        channel.handle(name, wrapped);
        registeredChannels.push(name);
    };

    handleMemoryIPC('memory:getUserPortrait', async () => {
        try {
            return { status: 'ok', data: { raw: await readUserPortrait() } };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });

    handleMemoryIPC('memory:listMemories', async () => {
        try {
            const registry = FactorialMemoryStore.getInstance(Setting.getInstance().getEffectiveWorkspace());
            const memories = await registry.listAllMemories();
            return {
                status: 'ok',
                data: memories.map(({ scope, chunk }) => ({
                    scope,
                    ...chunk
                }))
            };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });

    handleMemoryIPC('memory:updateUserPortrait', async (_event, content: string) => {
        try {
            await writeUserPortrait(content);
            return { status: 'ok', data: { raw: await readUserPortrait() } };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });

    handleMemoryIPC('memory:updateMemory', async (_event, uid: string, title: string, content: string) => {
        try {
            const registry = FactorialMemoryStore.getInstance(Setting.getInstance().getEffectiveWorkspace());
            return { status: 'ok', data: await registry.updateMemory(uid, title, content) };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });

    handleMemoryIPC('memory:removeMemory', async (_event, uid: string) => {
        try {
            const registry = FactorialMemoryStore.getInstance(Setting.getInstance().getEffectiveWorkspace());
            return { status: 'ok', data: await registry.removeMemory(uid) };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });

    handleMemoryIPC('memory:cleanup', async () => {
        try {
            const registry = FactorialMemoryStore.getInstance(Setting.getInstance().getEffectiveWorkspace());
            return { status: 'ok', data: await registry.cleanupStaleMemories() };
        } catch (error: any) {
            return { status: 'error', message: error?.message || String(error) };
        }
    });

    return () => {
        for (const name of registeredChannels) {
            channel.removeHandler(name);
        }
    };
}
