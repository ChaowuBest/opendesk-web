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

import type { App, LoginItemSettings } from 'electron';
import { logger } from '../../../main/utils/logger.js';
import type { StartupKit, StartupState } from '../common.js';

function errorDetails(error: unknown) {
    return { error: String(error), code: error instanceof Error && 'code' in error ? error.code : undefined };
}

function startupReason(state: LoginItemSettings): StartupState['reason'] {
    const items = state.launchItems ?? [];
    if (!state.openAtLogin) {
        return items.length > 0 || state.executableWillLaunchAtLogin ? 'windows-other-entry' : 'windows-not-found';
    }
    if (state.executableWillLaunchAtLogin) return undefined;
    return items.length > 0 && items.every((item) => item.enabled === false)
        ? 'windows-disabled'
        : 'windows-unverified';
}

export class WindowsStartupKit implements StartupKit {
    private readonly loginPath: string;

    constructor(
        private readonly app: Pick<App, 'getLoginItemSettings' | 'setLoginItemSettings'> &
            Partial<Pick<App, 'getVersion'>>,
        private readonly executable = process.execPath
    ) {
        // Electron parses the lookup path as a Windows command line. Keep "Program Files" in argv[0].
        this.loginPath = /\s/.test(executable) ? `"${executable}"` : executable;
    }

    private snapshot() {
        const state = this.app.getLoginItemSettings({ path: this.loginPath, args: [] });
        return {
            openAtLogin: state.openAtLogin,
            executableWillLaunchAtLogin: state.executableWillLaunchAtLogin,
            enabled: state.openAtLogin && state.executableWillLaunchAtLogin,
            reason: startupReason(state),
            // Arguments of other startup entries may contain credentials.
            launchItems: state.launchItems?.map(({ name, path, scope, enabled, args }) => ({
                name,
                path,
                scope,
                enabled,
                argCount: args?.length
            }))
        };
    }

    private log(level: 'info' | 'warn' | 'error', details: Record<string, unknown>) {
        const context = {
            appVersion: this.app.getVersion?.(),
            electron: process.versions.electron,
            executable: this.executable,
            loginPath: this.loginPath,
            ...details
        };
        logger[level](`[WindowsStartup] ${JSON.stringify(context)}`);
    }

    async getState(): Promise<StartupState> {
        try {
            const state = this.snapshot();
            // Compare only the flags. An unquoted lookup can match unrelated paths sharing the first word.
            const unquoted =
                state.openAtLogin && this.loginPath !== this.executable ? this.compareUnquoted() : undefined;
            this.log('info', { operation: 'read', ...state, unquoted });
            return { supported: true, enabled: state.enabled, mode: 'toggle', reason: state.reason };
        } catch (error) {
            this.log('error', { operation: 'read', ...errorDetails(error) });
            throw error;
        }
    }

    async delegateSetting(enabled?: boolean): Promise<void> {
        if (typeof enabled !== 'boolean') throw new TypeError('Expected a boolean');
        // Diagnostic reads must not block the change or replace the renderer's independent verification.
        const before = this.diagnosticSnapshot();
        const request = { operation: 'write', requested: enabled, before };
        try {
            this.app.setLoginItemSettings({ openAtLogin: enabled, path: this.loginPath, args: [] });
        } catch (error) {
            this.log('error', { ...request, ...errorDetails(error) });
            throw error;
        }
        const after = this.diagnosticSnapshot();
        this.log(after.enabled === enabled ? 'info' : 'warn', { ...request, after });
    }

    private compareUnquoted() {
        try {
            const { openAtLogin, executableWillLaunchAtLogin } = this.app.getLoginItemSettings({
                path: this.executable,
                args: []
            });
            return { openAtLogin, executableWillLaunchAtLogin };
        } catch (error) {
            return errorDetails(error);
        }
    }

    private diagnosticSnapshot() {
        try {
            return this.snapshot();
        } catch (error) {
            return { enabled: null, ...errorDetails(error) };
        }
    }
}
