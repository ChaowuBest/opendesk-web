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

export { registerAgentGateHandlers, registerSkillBlacklistHandlers } from './agentgate.js';
export {
    registerSharedApplicationRegistryHandlers,
    type ApplicationRegistryHandlerOptions
} from './application-registry.js';
export { getFeatureStatePayload, registerFeaturesHandlers, type FeaturesHandlerOptions } from './features.js';
export { registerMemoryHandlers } from './memory.js';
export { registerModeHandlers, type ModeHandlerOptions } from './mode.js';
export { registerRendererLogHandler } from './renderer-log.js';
export { registerSettingHandlers, rendererSettingsSnapshot, type SettingHandlerOptions } from './setting.js';
export { registerTaskManagerHandlers, type TaskManagerHandlerOptions } from './task-manager.js';
export { registerUsageHandlers } from './usage.js';
export { registerWorkspaceHandlers, type WorkspaceHandlerOptions } from './workspace.js';
