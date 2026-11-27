import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setCustomOpendeskDirectory } from '../../../../../main/utils/setting.js';
import { isNativeSqliteUnavailable, selectStorageBackend } from '../../../../../main/services/storage/platform.js';

const isolatedOpendeskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-platform-test-'));
setCustomOpendeskDirectory(isolatedOpendeskDir);

async function waitForFile(filePath: string, timeoutMs = 1000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!fs.existsSync(filePath)) {
        if (Date.now() >= deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return true;
}

async function main(): Promise<void> {
    const { logger, getLogFilename } = await import('../../../../../main/utils/logger.js');
    const logFilePath = path.join(isolatedOpendeskDir, 'logs', getLogFilename());
    assert.equal(fs.existsSync(logFilePath), false, 'importing logger should not activate its file transport');
    logger.info('platform test: activate the isolated file transport');
    assert.ok(await waitForFile(logFilePath), 'the first log should use the isolated OpenDesk directory');

    const purposes = ['base', 'bm25', 'tag', 'vector', 'chunk', 'tokenizer'] as const;
    const desktop = ['native', 'native', 'native', 'lancedb', 'lancedb', 'native'];
    for (const [platform, arch] of [
        ['darwin', 'arm64'],
        ['darwin', 'x64'],
        ['win32', 'x64'],
        ['linux', 'arm64'],
        ['linux', 'x64']
    ]) {
        assert.deepEqual(
            purposes.map((purpose) => selectStorageBackend(purpose, { platform, arch })),
            desktop
        );
    }
    assert.deepEqual(
        purposes.map((purpose) => selectStorageBackend(purpose, { platform: 'win32', arch: 'arm64' })),
        Array(6).fill('wasm')
    );
    assert.deepEqual(
        purposes.map((purpose) => selectStorageBackend(purpose, { platform: 'openharmony', arch: 'arm64' })),
        ['arkdata', 'arkdata', 'arkdata', 'arkdata', 'arkdata', 'harmonyos-intl']
    );
    // Defaults follow the current process on every call.
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const arch = Object.getOwnPropertyDescriptor(process, 'arch')!;
    try {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        Object.defineProperty(process, 'arch', { value: 'arm64' });
        assert.equal(selectStorageBackend('chunk'), 'wasm');
        Object.defineProperty(process, 'arch', { value: 'x64' });
        assert.equal(selectStorageBackend('chunk'), 'lancedb');
    } finally {
        Object.defineProperty(process, 'platform', platform);
        Object.defineProperty(process, 'arch', arch);
    }
    assert.equal(isNativeSqliteUnavailable(new Error('better_sqlite3.node missing')), true);
    assert.equal(isNativeSqliteUnavailable(new Error('totally unrelated')), false);
}

try {
    await main();
    console.log('platform selection and isolated logging passed');
} finally {
    fs.rmSync(isolatedOpendeskDir, { recursive: true, force: true });
}
