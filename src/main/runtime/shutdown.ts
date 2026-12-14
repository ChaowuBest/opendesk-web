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

import { GlobalState } from '../aikernel/states/global.js';
import { TaskView } from '../aikernel/task/view.js';
import { disposePluginHost } from '../applications/pluginmgr/index.js';
import { ApplicationRegistry } from '../applications/registry.js';
import { closeTempDir } from '../utils/temp.js';

export interface KernelShutdownHooks {
    beforeCloseTempDir?: () => Promise<void> | void;
    afterCloseTempDir?: () => Promise<void> | void;
}

export async function shutdownKernelResources(hooks: KernelShutdownHooks = {}): Promise<void> {
    try {
        await GlobalState.getCurrentInstance()?.taskManagerState.flushAllPendingSaves();
    } catch {
        // best-effort flush
    }

    for (const application of ApplicationRegistry.applications.values()) {
        try {
            await application.beforeExit();
        } catch {
            // best-effort app exit
        }
    }

    try {
        await TaskView.flushPendingWrites();
    } catch {
        // best-effort taskView flush
    }

    try {
        await disposePluginHost();
    } catch {
        // best-effort plugin host dispose
    }

    await hooks.beforeCloseTempDir?.();
    closeTempDir();
    await hooks.afterCloseTempDir?.();
}
