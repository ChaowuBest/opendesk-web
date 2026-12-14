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

import { screen, type IpcMain } from 'electron';
import { Setting } from '../../utils/setting.js';

export interface ElectronDisplayHandlerOptions {
    readUserScaleFactor: () => number;
    applyEffectiveZoomToWindow: () => void;
}

export function registerElectronDisplayHandlers(ipcMain: IpcMain, options: ElectronDisplayHandlerOptions): void {
    ipcMain.handle('display:getScaleFactor', () => {
        try {
            return { status: 'ok', data: options.readUserScaleFactor() };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });

    ipcMain.handle('display:setScaleFactor', (_event, factor) => {
        try {
            if (!Number.isFinite(factor)) factor = 1;
            const clamped = Math.max(0.5, Math.min(2.0, factor));
            const rounded = Math.round(clamped * 10) / 10;
            const currentData = Setting.getInstance().getData();
            Setting.getInstance().setData({
                ...currentData,
                gui_config: { ...(currentData.gui_config || {}), scale_factor: rounded }
            });
            options.applyEffectiveZoomToWindow();
            return { status: 'ok', data: rounded };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });

    ipcMain.handle('display:adjustScaleFactor', (_event, delta) => {
        try {
            const current = options.readUserScaleFactor();
            const next = Math.round((current + delta) * 10) / 10;
            const clamped = Math.max(0.5, Math.min(2.0, next));
            const currentData = Setting.getInstance().getData();
            Setting.getInstance().setData({
                ...currentData,
                gui_config: { ...(currentData.gui_config || {}), scale_factor: clamped }
            });
            options.applyEffectiveZoomToWindow();
            return { status: 'ok', data: clamped };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });
}

export function registerElectronScreenHandlers(ipcMain: IpcMain): void {
    ipcMain.handle('screen:getDisplayScaleFactors', () => {
        try {
            const displays = screen.getAllDisplays();
            const scaleFactors = displays.map((display) => ({
                id: display.id,
                scaleFactor: display.scaleFactor,
                bounds: display.bounds,
                workArea: display.workArea,
                rotation: display.rotation,
                internal: display.internal,
                touchSupport: display.touchSupport
            }));
            return { status: 'ok', data: scaleFactors };
        } catch (error: any) {
            return { status: 'error', message: error.message };
        }
    });
}
