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

export { registerApplicationRegistryHandlers } from './application-registry.js';
export { registerElectronAuthHandlers } from './auth.js';
export { createElectronMainChannel } from './channel.js';
export {
    registerElectronDisplayHandlers,
    registerElectronScreenHandlers,
    type ElectronDisplayHandlerOptions
} from './display.js';
export { registerElectronExportHandlers, type ElectronExportHandlerOptions } from './export.js';
export { registerElectronFSHandlers, registerElectronSystemFSHandlers } from './fs.js';
export { registerElectronNotificationHandlers } from './notification.js';
export { registerElectronSettingHandlers, type ElectronSettingHandlerOptions } from './setting.js';
export { registerElectronTaskSearchHandlers } from './task-search.js';
export { registerElectronTaskSubscriptionHandlers } from './task-subscriptions.js';
export {
    registerElectronRendererHeartbeatHandler,
    registerElectronShadowResizeHandlers,
    registerElectronWindowControlHandlers,
    registerElectronWindowDragHandlers,
    type ElectronRendererHeartbeatHandlerOptions,
    type ElectronWindowControlHandlerOptions
} from './window.js';
export { registerElectronWorkspaceHandlers, type ElectronWorkspaceHandlerOptions } from './workspace.js';
