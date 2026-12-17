import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('run-tests passes concurrency to Node before the test path and respects explicit limits', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'opendesk-test-runner-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const probe = join(dir, 'probe.cjs');
    writeFileSync(probe, "console.log(process.execArgv.filter(arg => arg.startsWith('--test-concurrency=')))");

    function run(...options: string[]): string[] {
        const env = { ...process.env };
        delete env.NODE_TEST_CONTEXT;
        const output = execFileSync(
            process.execPath,
            ['--import', 'tsx', 'scripts/run-tests.ts', process.execPath, '--test', ...options, probe],
            { env, encoding: 'utf8' }
        );
        return output.match(/--test-concurrency=\d+/g) ?? [];
    }

    assert.match(run().join(' '), /^--test-concurrency=[1-6]$/);
    assert.deepEqual(run('--test-concurrency=2'), ['--test-concurrency=2']);
});
