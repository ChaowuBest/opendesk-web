import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SkillRegistry } from '../../../main/applications/skillmgr/utils/skill-registry.js';

interface ScriptRunner {
    _runScript(scriptPath: string, skillDir: string, input: string, timeoutMs?: number): Promise<string>;
}

const registry = SkillRegistry.getInstance() as unknown as ScriptRunner;

let workDir: string;

beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-skill-script-'));
});

afterEach(async () => {
    // Windows 上 taskkill 是异步行事的：超时用例 settle 时被杀的进程可能还没释放
    // 脚本文件句柄，立刻删目录会 EPERM，给几次重试。
    for (let attempt = 0; ; attempt++) {
        try {
            fs.rmSync(workDir, { recursive: true, force: true });
            return;
        } catch (error) {
            if (attempt === 19) {
                throw error;
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }
});

function writeScript(name: string, body: string): string {
    const scriptPath = path.join(workDir, name);
    fs.writeFileSync(scriptPath, body, 'utf8');
    return scriptPath;
}

type RunOutcome =
    | { state: 'resolved'; value: string }
    | { state: 'rejected'; error: Error }
    | { state: 'hung' };

/** 把「是否 settle」变成可断言的返回值，避免实现回归时测试挂到 Jest 超时。 */
async function outcomeOf(run: Promise<string>): Promise<RunOutcome> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hung = new Promise<RunOutcome>((resolve) => {
        timer = setTimeout(() => resolve({ state: 'hung' }), 3_000);
    });
    try {
        return await Promise.race<RunOutcome>([
            run.then(
                (value) => ({ state: 'resolved', value }) as const,
                (error: Error) => ({ state: 'rejected', error }) as const
            ),
            hung
        ]);
    } finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}

function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

async function waitUntilGone(pid: number, timeoutMs = 3_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (isAlive(pid) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

describe('skill script execution timeout', () => {
    test('a hanging script is killed and rejected instead of blocking forever', async () => {
        const scriptPath = writeScript('hang.js', 'setInterval(() => undefined, 1_000);');

        const outcome = await outcomeOf(registry._runScript(scriptPath, workDir, '', 200));

        // 没有超时保护时这里会是 'hung'：子进程永远不退出，Promise 永不 settle。
        expect(outcome.state).toBe('rejected');
    });

    test('the timeout error names the script and keeps its collected output', async () => {
        const scriptPath = writeScript(
            'hang-named.js',
            'process.stderr.write("diagnostic-before-hang\\n"); setInterval(() => undefined, 1_000);'
        );

        const outcome = await outcomeOf(registry._runScript(scriptPath, workDir, '', 400));

        expect(outcome.state).toBe('rejected');
        const message = outcome.state === 'rejected' ? outcome.error.message : '';
        expect(message).toMatch(/脚本执行超时（400ms），已终止: hang-named\.js/);
        expect(message).toContain('diagnostic-before-hang');
    });

    test('the timeout also kills processes the script started', async () => {
        const pidFile = path.join(workDir, 'grandchild.pid');
        const scriptPath = writeScript(
            'hang-with-child.js',
            `
            const { spawn } = require('node:child_process');
            const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
            require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
            setInterval(() => {}, 1000);
            `
        );

        const outcome = await outcomeOf(registry._runScript(scriptPath, workDir, '', 800));
        expect(outcome.state).toBe('rejected');

        const pid = Number(fs.readFileSync(pidFile, 'utf8'));
        expect(pid).toBeGreaterThan(0);
        await waitUntilGone(pid);
        // 只 kill 直接子进程时，孙进程会变孤儿继续活着。
        expect(isAlive(pid)).toBe(false);
    });

    test('a script that finishes keeps working and returns its stdout', async () => {
        const scriptPath = writeScript('ok.js', 'process.stdout.write("hello from skill");');

        await expect(registry._runScript(scriptPath, workDir, '', 2_000)).resolves.toBe('hello from skill');
    });

    test('a non-zero exit keeps the legacy result format', async () => {
        const scriptPath = writeScript('fail.js', 'process.stderr.write("boom"); process.exit(3);');

        await expect(registry._runScript(scriptPath, workDir, '', 2_000)).resolves.toBe('[脚本退出码 3]\nboom');
    });

    test('the script still receives SKILL_INPUT', async () => {
        const scriptPath = writeScript('echo.js', 'process.stdout.write(process.env.SKILL_INPUT || "");');

        await expect(registry._runScript(scriptPath, workDir, 'payload-42', 2_000)).resolves.toBe('payload-42');
    });
});
