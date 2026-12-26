/**
 * Tests for BrowserManager and BrowserController.
 *
 * These tests mock the Electron APIs since we run in Node, not Electron.
 */

import {
    BrowserManager,
    BrowserController,
    BrowserScriptGenerators,
    makeCallBrowserScript,
    makeExecuteScriptOnBrowser
} from '../main';
import { jest } from '@jest/globals';

// Mock script generator — injects beforeCallRenderer hooks
const mockScriptGen: BrowserScriptGenerators = {
    beforeCallRenderer: [
        (taskId: string) =>
            `var el = document.getElementById('task-${taskId}-artifacts'); if (el && typeof el.ensureBrowserReady === 'function') el.ensureBrowserReady();`
    ]
};

describe('embedBrowserUse/main', () => {
    afterEach(() => {
        // Clean up controllers between tests
        BrowserManager.removeController('test-1');
        BrowserManager.removeController('test-2');
    });

    describe('BrowserManager', () => {
        it('preserves host-only and domain cookie scopes when persisting sessions', async () => {
            const sid = { name: 'sid', value: 'v1', path: '/app', secure: true, httpOnly: true };
            const cookies = {
                get: jest.fn(async () => [
                    { ...sid, domain: 'app.example.test', hostOnly: true },
                    { ...sid, domain: '.example.test', hostOnly: false }
                ]),
                set: jest.fn<Electron.Cookies['set']>().mockResolvedValue(undefined)
            };
            const previous = BrowserManager.browserSession;
            BrowserManager['_browserSession'] = { cookies } as unknown as Electron.Session;
            try {
                await BrowserManager.persistSessionCookies();
            } finally {
                BrowserManager['_browserSession'] = previous;
            }

            expect(cookies.get).toHaveBeenCalledWith({ session: true });
            const [[host], [domain]] = cookies.set.mock.calls;
            expect(host).toMatchObject({
                ...sid,
                url: 'https://app.example.test/app',
                expirationDate: expect.any(Number)
            });
            expect(host).not.toHaveProperty('domain');
            expect(domain).toMatchObject({ ...sid, url: 'https://example.test/app', domain: '.example.test' });
        });

        it('should create and retrieve controllers', () => {
            const ctrl = BrowserManager.getOrCreateController('test-1', null);
            expect(ctrl).toBeInstanceOf(BrowserController);
            expect(ctrl.id).toBe('test-1');
        });

        it('should return the same controller for the same id', () => {
            const ctrl1 = BrowserManager.getOrCreateController('test-1', null);
            const ctrl2 = BrowserManager.getOrCreateController('test-1', null);
            expect(ctrl1).toBe(ctrl2);
        });

        it('should return different controllers for different ids', () => {
            const ctrl1 = BrowserManager.getOrCreateController('test-1', null);
            const ctrl2 = BrowserManager.getOrCreateController('test-2', null);
            expect(ctrl1).not.toBe(ctrl2);
        });

        it('should get existing controller', () => {
            BrowserManager.getOrCreateController('test-1', null);
            const ctrl = BrowserManager.getController('test-1');
            expect(ctrl).toBeDefined();
            expect(ctrl!.id).toBe('test-1');
        });

        it('should return undefined for non-existent controller', () => {
            expect(BrowserManager.getController('nonexistent')).toBeUndefined();
        });

        it('should remove controller', () => {
            BrowserManager.getOrCreateController('test-1', null);
            BrowserManager.removeController('test-1');
            expect(BrowserManager.getController('test-1')).toBeUndefined();
        });

        it('should handle removing non-existent controller', () => {
            expect(() => BrowserManager.removeController('nonexistent')).not.toThrow();
        });

        it('should remove all controllers (app exit / test cleanup)', () => {
            BrowserManager.getOrCreateController('test-1', null);
            BrowserManager.getOrCreateController('test-2', null);

            BrowserManager.removeAllControllers();

            expect(BrowserManager.getController('test-1')).toBeUndefined();
            expect(BrowserManager.getController('test-2')).toBeUndefined();
        });

        it('should set main window on all controllers', () => {
            const ctrl1 = BrowserManager.getOrCreateController('test-1', null);
            const ctrl2 = BrowserManager.getOrCreateController('test-2', null);
            const mockWindow = { isDestroyed: () => false } as any;
            BrowserManager.setMainWindow(mockWindow);
            // Verify by trying to use it (would throw otherwise)
            expect(ctrl1.id).toBe('test-1');
            expect(ctrl2.id).toBe('test-2');
            BrowserManager.setMainWindow(null);
        });

        it('bind should register IPC handlers', () => {
            const handlers = new Map<string, (...args: unknown[]) => unknown>();
            const mockIpcMain = {
                handle: (channel: string, listener: (...args: unknown[]) => unknown) => {
                    handlers.set(channel, listener);
                }
            };

            // Reset bound state for testing - we access internals directly
            (BrowserManager as any)._bound = false;
            BrowserManager.bind(mockIpcMain as any, mockScriptGen);

            expect(handlers.has('embedBrowser:navigate')).toBe(true);
            expect(handlers.has('embedBrowser:getState')).toBe(true);
            expect(handlers.has('embedBrowser:executeScript')).toBe(true);
            expect(handlers.has('embedBrowser:goBack')).toBe(true);
            expect(handlers.has('embedBrowser:goForward')).toBe(true);
            expect(handlers.has('embedBrowser:refresh')).toBe(true);
            expect(handlers.has('embedBrowser:captureScreenshot')).toBe(true);
            expect(handlers.has('embedBrowser:listTabs')).toBe(true);
            expect(handlers.has('embedBrowser:addTab')).toBe(true);
            expect(handlers.has('embedBrowser:closeTab')).toBe(true);
            expect(handlers.has('embedBrowser:switchTab')).toBe(true);
            expect(handlers.has('embedBrowser:getWebContentsId')).toBe(true);
        });
    });

    describe('BrowserController', () => {
        it('should have the correct id', () => {
            const ctrl = new BrowserController('my-task', null, mockScriptGen);
            expect(ctrl.id).toBe('my-task');
        });

        it('should throw when calling callRendererBrowser with no window', async () => {
            const ctrl = new BrowserController('my-task', null, mockScriptGen);
            await expect(ctrl.callRendererBrowser('browserGetState')).rejects.toThrow('No main window');
        });

        it('should throw when calling runOnActiveWebview with no window', async () => {
            const ctrl = new BrowserController('my-task', null, mockScriptGen);
            await expect(ctrl.runOnActiveWebview('1+1')).rejects.toThrow('No main window');
        });

        it('should return null for getCDPSession with no window', async () => {
            const ctrl = new BrowserController('my-task', null, mockScriptGen);
            const session = await ctrl.getCDPSession();
            expect(session).toBeNull();
        });

        it('uploadFile should require at least one file path before touching CDP', async () => {
            const ctrl = new BrowserController('my-task', null, mockScriptGen);
            await expect(ctrl.uploadFile('e1', [])).rejects.toThrow('No files specified for upload');
        });

        it('upload event dispatch should tolerate inputs removed by page updates', () => {
            const ctrl = new BrowserController('my-task', null, mockScriptGen);
            const script = (ctrl as any)._makeDispatchFileInputEventsScript('upload-token');
            expect(script).toContain('detachedBeforeEvents');
            expect(script).not.toContain('before upload events could be dispatched');
        });

        it('pressKey should use the existing webview focus without changing host focus', async () => {
            const executedScripts: string[] = [];
            const mockWindow = {
                isDestroyed: () => false,
                focus: jest.fn(),
                webContents: {
                    executeJavaScript: jest.fn(async (script: string) => {
                        executedScripts.push(script);
                        return { result: true };
                    })
                }
            };
            const session = {
                webContents: {
                    focus: jest.fn()
                },
                send: jest.fn(async () => ({})),
                isHealthy: jest.fn(async () => true),
                // pressKey 现在会先启用 JS 对话框接管（BUG-02 修复）
                ensureDialogHandling: jest.fn(async () => {})
            };
            const ctrl = new BrowserController('my-task', mockWindow as any, mockScriptGen);
            (ctrl as any).requireCDP = jest.fn(async () => session);

            await ctrl.pressKey('Tab');

            expect(mockWindow.focus).not.toHaveBeenCalled();
            expect(session.webContents.focus).not.toHaveBeenCalled();
            expect(executedScripts.some((script) => script.includes('browserHasActiveWebviewFocus'))).toBe(true);
            expect(session.send).toHaveBeenCalledTimes(1);
            expect(session.send).toHaveBeenCalledWith(
                'Runtime.evaluate',
                expect.objectContaining({
                    returnByValue: true,
                    expression: expect.stringContaining('orderedFocusableElements')
                })
            );
            expect(session.send).not.toHaveBeenCalledWith('Input.dispatchKeyEvent', expect.anything());
        });

        it('pressKey should preserve host focus and avoid native input when the webview is not already focused', async () => {
            const mockWindow = {
                isDestroyed: () => false,
                focus: jest.fn(),
                webContents: {
                    executeJavaScript: jest.fn(async (script: string) => ({
                        result: script.includes('browserHasActiveWebviewFocus') ? false : true
                    }))
                }
            };
            const session = {
                webContents: {
                    focus: jest.fn()
                },
                send: jest.fn(async () => ({})),
                isHealthy: jest.fn(async () => true),
                // pressKey 现在会先启用 JS 对话框接管（BUG-02 修复）
                ensureDialogHandling: jest.fn(async () => {})
            };
            const ctrl = new BrowserController('background-task', mockWindow as any, mockScriptGen);
            (ctrl as any).requireCDP = jest.fn(async () => session);

            await ctrl.pressKey('Enter');

            expect(mockWindow.focus).not.toHaveBeenCalled();
            expect(session.webContents.focus).not.toHaveBeenCalled();
            expect(session.send).toHaveBeenCalledWith(
                'Runtime.evaluate',
                expect.objectContaining({ expression: expect.stringContaining('key: "Enter"') })
            );
            expect(session.send).not.toHaveBeenCalledWith('Input.dispatchKeyEvent', expect.anything());
        });

        it('dispose should clean up', () => {
            const ctrl = new BrowserController('my-task', null, mockScriptGen);
            expect(() => ctrl.dispose()).not.toThrow();
        });
    });

    describe('Script generators', () => {
        it('beforeCallRenderer hook (mock) should produce script with task id', () => {
            const hook = mockScriptGen.beforeCallRenderer[0];
            const script = hook('task-42');
            expect(script).toContain('task-42');
            expect(script).toContain('task-task-42-artifacts');
        });

        it('makeCallBrowserScript should produce valid IIFE', () => {
            const script = makeCallBrowserScript('task-1', 'browserNavigate', ['https://example.com']);
            expect(script).toContain('browserNavigate');
            expect(script).toContain('https://example.com');
            expect(script).toContain('task-1-artifacts');
            // Should NOT contain beforeCallRenderer hook logic
            expect(script).not.toContain('ensureTaskViewExists');
        });

        it('makeCallBrowserScript should await asynchronous renderer methods', async () => {
            const element = {
                _suppressBrowserAutoSwitch: true,
                browserNavigate: jest.fn(async () => {
                    await Promise.resolve();
                    return 'navigated';
                })
            };
            const previousDocument = (globalThis as any).document;
            (globalThis as any).document = {
                getElementById: jest.fn(() => element)
            };

            try {
                const result = await eval(
                    makeCallBrowserScript('task-1', 'browserNavigate', [' `https://example.com` '])
                );
                expect(result).toEqual({ result: 'navigated' });
                expect(element._suppressBrowserAutoSwitch).toBe(false);
            } finally {
                (globalThis as any).document = previousDocument;
            }
        });

        it('makeCallBrowserScript should serialize asynchronous renderer errors', async () => {
            const element = {
                _suppressBrowserAutoSwitch: true,
                browserNavigate: jest.fn(async () => {
                    throw new Error('layout not ready');
                })
            };
            const previousDocument = (globalThis as any).document;
            (globalThis as any).document = {
                getElementById: jest.fn(() => element)
            };

            try {
                const result = await eval(
                    makeCallBrowserScript('task-1', 'browserNavigate', [' `https://example.com` '])
                );
                expect(result).toEqual({ error: 'layout not ready' });
                expect(element._suppressBrowserAutoSwitch).toBe(false);
            } finally {
                (globalThis as any).document = previousDocument;
            }
        });

        it('makeExecuteScriptOnBrowser should produce valid IIFE', () => {
            const script = makeExecuteScriptOnBrowser('task-1', 'document.title');
            expect(script).toContain('browserExecuteScript');
            expect(script).toContain('document.title');
            // Should NOT contain beforeCallRenderer hook logic
            expect(script).not.toContain('ensureTaskViewExists');
        });

        it('BrowserScriptGenerators supports multiple hooks', () => {
            const multiGen: BrowserScriptGenerators = {
                beforeCallRenderer: [(id) => `/* hook1 ${id} */`, (id) => `/* hook2 ${id} */`]
            };
            expect(multiGen.beforeCallRenderer).toHaveLength(2);
            expect(multiGen.beforeCallRenderer[0]('test')).toContain('hook1');
            expect(multiGen.beforeCallRenderer[1]('test')).toContain('hook2');
        });
    });
});
