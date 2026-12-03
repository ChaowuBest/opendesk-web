import { EventEmitter } from 'node:events';
import { join } from 'node:path';

export const settings = { root: '', selectedPath: '' };
export const handlers = new Map();
export const app = Object.assign(new EventEmitter(), {
    isPackaged: true,
    whenReady: async () => {},
    getLocale: () => 'en-US',
    getSystemLocale: () => 'en-US',
    getName: () => 'OpenDesk',
    getVersion: () => '0.0.0',
    getPath: (name) => join(settings.root, name),
    getAppPath: () => settings.root
});
export const ipcMain = Object.assign(new EventEmitter(), {
    handle: (channel, handler) => handlers.set(channel, handler),
    removeHandler: (channel) => handlers.delete(channel)
});
export const BrowserWindow = { fromWebContents: () => null, getAllWindows: () => [], getFocusedWindow: () => null };
export const contents = new Map();
export const webContents = { getAllWebContents: () => [...contents.values()], fromId: (id) => contents.get(id) };
export const dialog = { showSaveDialog: async () => ({ canceled: false, filePath: settings.selectedPath }) };
export const session = { defaultSession: { protocol: { handle() {}, isProtocolHandled: () => false } } };
export const Menu = { buildFromTemplate: () => ({}), setApplicationMenu() {} };
export const shell = { showItemInFolder() {} };
export const clipboard = {};
export const nativeImage = {};
export const net = {};
export const protocol = {};
export const desktopCapturer = {};
export const screen = {};
export const systemPreferences = {};
export const WebContentsView = {};
export const ipcRenderer = {};
export const webUtils = {};
