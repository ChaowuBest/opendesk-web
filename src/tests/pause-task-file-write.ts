import fs from 'node:fs';
import { jest } from '@jest/globals';

export function pauseTaskFileWrite(destination: string) {
    const original = fs.createWriteStream.bind(fs);
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    let held = false;
    const spy = jest.spyOn(fs, 'createWriteStream').mockImplementation((file, options) => {
        const stream = original(file, options);
        const temporaryPath = String(file);
        if (!held && temporaryPath.startsWith(`${destination}.`) && temporaryPath.endsWith('.tmp')) {
            held = true;
            const finalize = stream._final?.bind(stream);
            stream._final = (callback) => {
                entered.resolve();
                void gate.promise.then(() => {
                    if (finalize) finalize(callback);
                    else callback();
                });
            };
        }
        return stream;
    });
    return { reached: entered.promise, resume: () => gate.resolve(), restore: () => spy.mockRestore() };
}
