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

import type { App } from 'electron';
import { logger } from '../../../main/utils/logger.js';
import { isOpendeskDebugMode } from '../../../main/utils/setting.js';
import type { StartupKit, StartupState } from '../common.js';

function errorDetails(error: unknown) {
    return { error: String(error), code: error instanceof Error && 'code' in error ? error.code : undefined };
}

// Electron reads the full command by AppUserModelID even when setLoginItemSettings
// specifies a name. Keep the existing product and development defaults for upgrades.
export function getWindowsAppUserModelId(isPackaged: boolean): string {
    if (isOpendeskDebugMode()) return 'OpenDesk.Debug';
    return isPackaged ? 'electron.app.opendesk' : 'electron.app.Electron';
}

export class WindowsStartupKit implements StartupKit {
    private readonly loginPath: string;
    private readonly entryName: string;

    constructor(
        private readonly app: Pick<App, 'getLoginItemSettings' | 'setLoginItemSettings' | 'isPackaged'> &
            Partial<Pick<App, 'getVersion'>>,
        private readonly executable = process.execPath
    ) {
        this.entryName = getWindowsAppUserModelId(app.isPackaged);
        // Electron parses the lookup path as a Windows command line. Keep "Program Files" in argv[0].
        this.loginPath = /\s/.test(executable) ? `"${executable}"` : executable;
    }

    private snapshot() {
        const state = this.app.getLoginItemSettings({ path: this.loginPath, args: [] });
        // openAtLogin checks the current user's full command, including switches omitted by
        // launchItems.args. executableWillLaunchAtLogin combines all names and both scopes.
        const items = state.launchItems.filter((item) => item.path.toLowerCase() === this.executable.toLowerCase());
        const current = state.openAtLogin
            ? items.find(
                  (item) =>
                      item.scope === 'user' &&
                      item.name.toLowerCase() === this.entryName.toLowerCase() &&
                      item.args.length === 0
              )
            : undefined;
        const otherEntryEnabled = items.some((item) => item !== current && item.enabled);
        const enabled = current?.enabled ?? (state.openAtLogin ? null : false);
        let reason: StartupState['reason'];
        if (enabled === null) reason = 'windows-unverified';
        else if (current && !enabled) reason = 'windows-disabled';
        else if (!current) reason = items.length ? 'windows-other-entry' : 'windows-not-found';

        return {
            openAtLogin: state.openAtLogin,
            executableWillLaunchAtLogin: state.executableWillLaunchAtLogin,
            enabled,
            reason,
            otherEntryEnabled,
            // Arguments of other startup entries may contain credentials.
            launchItems: state.launchItems.map((item) => ({
                name: item.name,
                path: item.path,
                scope: item.scope,
                enabled: item.enabled,
                argCount: item.args.length,
                matchesEntry: item === current
            }))
        };
    }

    private log(level: 'info' | 'warn' | 'error', details: Record<string, unknown>) {
        const context = {
            appVersion: this.app.getVersion?.(),
            electron: process.versions.electron,
            executable: this.executable,
            loginPath: this.loginPath,
            entryName: this.entryName,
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
            return {
                supported: true,
                enabled: state.enabled,
                mode: 'toggle',
                reason: state.reason,
                otherEntryEnabled: state.otherEntryEnabled || undefined
            };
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
            this.app.setLoginItemSettings({
                openAtLogin: enabled,
                name: this.entryName,
                path: this.loginPath,
                args: []
            });
        } catch (error) {
            this.log('error', { ...request, ...errorDetails(error) });
            throw error;
        }
        const after = this.diagnosticSnapshot();
        const confirmed = after.enabled === enabled && (enabled || !after.otherEntryEnabled);
        this.log(confirmed ? 'info' : 'warn', { ...request, after });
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
            return { enabled: null, otherEntryEnabled: undefined, ...errorDetails(error) };
        }
    }
}
