import { EventEmitter } from 'node:events';
import { beforeEach, expect, jest, test } from '@jest/globals';

const handlers = new Map<string, (...args: any[]) => Promise<unknown>>();
const kit = {
    initialize: jest.fn(async () => {}),
    start: jest.fn(async () => {}),
    peek: jest.fn(async () => ({ content: 'draft' })),
    stop: jest.fn(async () => 'final'),
    release: jest.fn(async () => {})
};
const getNativeBridge = () => ({ getSpeechKit: async () => kit });
jest.unstable_mockModule('electron', () => ({
    app: {},
    ipcMain: { handle: (name: string, handler: (...args: any[]) => Promise<unknown>) => handlers.set(name, handler) }
}));
jest.unstable_mockModule('../../../main/utils/logger.js', () => ({ logger: { info: jest.fn(), warn: jest.fn() } }));
jest.unstable_mockModule('../../../platforms/bridges/darwin/index.js', () => ({ getNativeBridge }));
jest.unstable_mockModule('../../../platforms/bridges/harmonyos/index.js', () => ({ getNativeBridge }));
jest.unstable_mockModule('../../../platforms/bridges/linux/index.js', () => ({ getNativeBridge }));
jest.unstable_mockModule('../../../platforms/bridges/win32/index.js', () => ({ getNativeBridge }));
const { registerNativeBridge } = await import('../../../platforms/bridges/main.js');

function renderer(sender = new EventEmitter()) {
    const senderFrame = { isDestroyed: () => false };
    return {
        sender,
        senderFrame,
        call: (method: string) => handlers.get('native:call')!({ sender, senderFrame }, `speechKit:${method}`)
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    registerNativeBridge();
});

test.each(['another window', 'another frame'])(
    'an active recording belongs to its initiating frame (%s)',
    async (kind) => {
        const owner = renderer();
        const other = renderer(kind === 'another frame' ? owner.sender : undefined);
        await owner.call('initialize');
        await owner.call('start');
        await expect(other.call('initialize')).rejects.toThrow();
        await expect(other.call('stop')).rejects.toThrow();
        await other.call('release');
        expect(kit.initialize).toHaveBeenCalledTimes(1);
        expect(kit.stop).not.toHaveBeenCalled();
        expect(kit.release).not.toHaveBeenCalled();
        await owner.call('release');
        await other.call('initialize');
        await other.call('release');
        expect(kit.initialize).toHaveBeenCalledTimes(2);
    }
);

test('navigation releases the native recording before another frame can initialize', async () => {
    const owner = renderer();
    const other = renderer();
    await owner.call('initialize');
    const release = Promise.withResolvers<void>();
    const releasing = Promise.withResolvers<void>();
    kit.release.mockImplementationOnce(() => {
        releasing.resolve();
        return release.promise;
    });
    owner.sender.emit('did-start-navigation', { frame: owner.senderFrame, isSameDocument: false });
    const initializing = other.call('initialize');
    try {
        await releasing.promise;
        expect(kit.release).toHaveBeenCalledTimes(1);
        expect(kit.initialize).toHaveBeenCalledTimes(1);
    } finally {
        release.resolve();
        await initializing;
        await other.call('release');
    }
    expect(kit.initialize).toHaveBeenCalledTimes(2);
});

test('a failed native initialization releases the session before another frame tries again', async () => {
    const owner = renderer();
    const other = renderer();
    const error = new Error('native speech initialization failed');
    kit.initialize.mockRejectedValueOnce(error);
    await expect(owner.call('initialize')).rejects.toBe(error);
    expect(kit.release).toHaveBeenCalledTimes(1);
    await other.call('initialize');
    await other.call('release');
});
