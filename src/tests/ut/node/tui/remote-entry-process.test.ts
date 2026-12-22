import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

// prettier-ignore
test(
    'CLI entry isolates noninteractive routes and handles interactive shutdown',
    { timeout: 120000 },
    async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-entry-routes-'));
        const source = path.resolve('src/main/cli.ts');
        const preload = path.join(root, 'observe.mjs');
        const recordEvent = `
import fs from 'node:fs';
const record = (event) => fs.appendFileSync(process.env.ENTRY_COUNTS + '.exit', event + '\\n');
`;
        const exitModules = {
            './applications/mobileaccess/tui.js': recordEvent + `
export function startTuiMobileAccess(app) {
    record('started');
    app.beforeExit = async () => {
        record('close');
        await new Promise(resolve => setTimeout(resolve, 20));
        record('closed');
    };
    setImmediate(() => {
        const mode = process.env.ENTRY_EXIT_MODE;
        if (mode.startsWith('SIG')) process.kill(process.pid, mode);
        else if (mode === 'uncaughtException') throw Error('synthetic fatal');
        else Promise.reject(Error('synthetic fatal'));
    });
}
`,
            './telemetry/index.js': recordEvent + `
export async function initTelemetry() {}
export async function shutdownTelemetry() { record('telemetry'); }
`
        };
        fs.writeFileSync(
            preload,
            `
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { isMainThread } from 'node:worker_threads';
const counts={assembly:0,bridge:0};
if(isMainThread) fs.writeFileSync(process.env.ENTRY_COUNTS,JSON.stringify(counts));
if(isMainThread) registerHooks({resolve(specifier,context,next){
 let changed=false;
 if(specifier.endsWith('/tui-network.js')) {counts.assembly++;changed=true;}
 if(specifier.includes('node-network-bridge.')) {counts.bridge++;changed=true;}
 if(changed){fs.writeFileSync(process.env.ENTRY_COUNTS+'.tmp',JSON.stringify(counts));
 fs.renameSync(process.env.ENTRY_COUNTS+'.tmp',process.env.ENTRY_COUNTS);}
 if(process.env.ENTRY_DENY_BRIDGE && specifier.includes('node-network-bridge.')) throw Error('synthetic missing runtime');
 return next(specifier,context);
}});
// Observe the real CLI handlers through the mobile lifecycle and telemetry boundaries.
const exitModules = ${JSON.stringify(exitModules)};
if (isMainThread && process.env.ENTRY_EXIT_MODE) registerHooks({
    resolve(specifier, context, next) {
        const body = context.parentURL?.endsWith('/src/main/cli.ts') && exitModules[specifier];
        return body ? { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(body) }
                    : next(specifier, context);
    }
});
globalThis.fetch=async()=>{throw Error('isolated external request blocked');};
`
        );
        const routes: Array<{
            args: string[]; code: number; pty?: boolean; denyBridge?: boolean; exitMode?: string;
        }> = [
            { args: ['--help'], code: 0 },
            { args: ['tools', '--help'], code: 0 },
            { args: ['account', '--help'], code: 0 },
            { args: ['serve', '--help'], code: 0 },
            { args: ['--headless'], code: 1 },
            { args: ['--resume', 'synthetic-missing', '-c', 'synthetic'], code: 1, pty: true },
            { args: [], code: 0, pty: true, denyBridge: true },
            ...['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection'].map((exitMode) => ({
                args: [], code: exitMode.startsWith('SIG') ? 0 : 1, pty: true, denyBridge: false, exitMode
            }))
        ];
        try {
            for (const [index, route] of routes.entries()) {
                const profile = path.join(root, String(index));
                fs.mkdirSync(profile);
                fs.writeFileSync(
                    path.join(profile, 'setting.json'),
                    JSON.stringify({
                        providers: [{ name: 'synthetic', base_url: 'http://127.0.0.1:1', api_key: 'synthetic' }],
                        models: [{ alias: 'B', provider_name: 'synthetic', model_name: 'B' }],
                        default_model: 'B'
                    })
                );
                const counts = path.join(profile, 'counts.json');
                const args = ['--import', preload, '--import', 'tsx', source, '--workspace', profile, ...route.args];
                const exitMode = route.exitMode ?? '';
                const env = {
                    ...process.env,
                    OPENDESK_CONFIG_DIRECTORY: profile,
                    OPENDDESK_CONFIG_DIRECTORY: '',
                    ENTRY_COUNTS: counts,
                    ENTRY_EXIT_MODE: exitMode,
                    ENTRY_DENY_BRIDGE: route.denyBridge ? '1' : ''
                };
                if (route.pty) {
                    const pty = createRequire(import.meta.url)('node-pty');
                    const child = pty.spawn(process.execPath, args, {
                        cwd: process.cwd(),
                        env,
                        cols: 100,
                        rows: 30,
                        name: 'xterm-256color'
                    });
                    let text = '';
                    child.onData((data: string) => {
                        text = (text + data).slice(-32768);
                    });
                    try {
                        if (route.denyBridge) {
                            const end = performance.now() + 10000;
                            while (!fs.existsSync(counts) || JSON.parse(fs.readFileSync(counts, 'utf8')).bridge === 0) {
                                assert.ok(performance.now() < end, 'actual remote preparation reached');
                                await new Promise((resolve) => setTimeout(resolve, 50));
                            }
                            child.write('/help\r');
                            const helpEnd = performance.now() + 3000;
                            while (!text.includes('Commands') && !text.includes('快捷键') && !text.includes('命令')) {
                                assert.ok(performance.now() < helpEnd, 'local help remains interactive');
                                await new Promise((resolve) => setTimeout(resolve, 50));
                            }
                            child.kill('SIGTERM');
                        }
                        const result = await new Promise<{ exitCode: number }>((resolve, reject) => {
                            const timer = setTimeout(
                                () => reject(Error(`isolated PTY route timeout: ${exitMode || route.args.join(' ') || 'missing bridge'}`)),
                                exitMode ? 20000 : 10000
                            );
                            child.onExit((result: { exitCode: number }) => {
                                clearTimeout(timer);
                                resolve(result);
                            });
                        });
                        assert.equal(result.exitCode, route.code, exitMode);
                        if (exitMode) {
                            const events = fs.readFileSync(counts + '.exit', 'utf8').trim().split('\n');
                            if (exitMode.startsWith('SIG')) {
                                assert.deepEqual(events, ['started', 'close', 'closed', 'telemetry']);
                            } else {
                                assert.deepEqual(events, ['started']);
                                assert.ok(text.includes('[OpenDesk FATAL] ' + exitMode) && text.includes('synthetic fatal'));
                            }
                        }
                    } finally {
                        child.kill();
                    }
                } else {
                    const child = spawn(process.execPath, args, { env, stdio: 'ignore' });
                    const result = await new Promise<number | null>((resolve, reject) => {
                        const timer = setTimeout(() => {
                            child.kill();
                            reject(Error('isolated parse timeout'));
                        }, 10000);
                        child.once('error', reject);
                        child.once('exit', (code) => {
                            clearTimeout(timer);
                            resolve(code);
                        });
                    });
                    assert.equal(result, route.code);
                }
                if (route.denyBridge) assert.ok(JSON.parse(fs.readFileSync(counts, 'utf8')).bridge > 0);
                else assert.deepEqual(JSON.parse(fs.readFileSync(counts, 'utf8')), { assembly: 0, bridge: 0 });
            }
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    }
);

test('ordinary CLI sessions start with file indexing disabled', { timeout: 150000 }, async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-cli-filemgr-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const source = path.resolve('src/main/cli.ts');
    const moduleUrl = (file: string) => new URL(file, import.meta.url).href;
    const preload =
        'data:text/javascript,' +
        encodeURIComponent(`
import fs from 'node:fs';
import { isMainThread, workerData } from 'node:worker_threads';

const record = (key, value) => fs.appendFileSync(process.env.CLI_FILEMGR_EVENTS,
    JSON.stringify([key, value]) + '\\n');
globalThis.fetch = async () => { throw Error('isolated external request blocked'); };
if (isMainThread) {
    const { ApplicationRegistry } = await import(${JSON.stringify(moduleUrl('../../../../main/applications/registry.ts'))});
    const { OpenDeskTUI } = await import(${JSON.stringify(moduleUrl('../../../../main/tui/entry.ts'))});
    const { HeadlessRunner } = await import(${JSON.stringify(moduleUrl('../../../../main/tui/headless.ts'))});
    const start = OpenDeskTUI.prototype.start;
    OpenDeskTUI.prototype.start = function (...args) {
        record('route', 'tui');
        return start.apply(this, args);
    };
    OpenDeskTUI.prototype.executeCommand = () => { record('route', 'command'); };
    OpenDeskTUI.prototype.resumeTask = () => { record('route', 'resume'); };
    HeadlessRunner.prototype.execute = () => { record('route', 'headless'); };
    const ensureFullyLoaded = ApplicationRegistry.ensureFullyLoaded;
    ApplicationRegistry.ensureFullyLoaded = async function () {
        await ensureFullyLoaded.call(this);
        const filemgr = this.getApplication('filemgr');
        const [toolset] = await filemgr.getToolsets();
        record('tools', [...toolset.getTools().keys()]);
        if (process.env.CLI_CHECK_INTERACTIVE) {
            void (async () => {
                const file = process.env.OPENDESK_CONFIG_DIRECTORY + '/workspace-note-completion.txt';
                const written = await toolset.callTool('writeFile', { path: file, content: 'cli file tools work' });
                const read = await toolset.callTool('readFile', { file_path: file });
                record('file-tools', [written.status, read.status, String(read.result).includes('cli file tools work')]);
            })().catch((error) => record('file-tools-error', String(error)));
        }
    };
} else {
    const { default: FileManagerWorker } = await import(${JSON.stringify(moduleUrl('../../../../main/applications/filemgr/worker.js'))});
    const { FSStorage } = await import(${JSON.stringify(moduleUrl('../../../../main/applications/filemgr/storage.js'))});
    record('snapshot', workerData.disabledFeatures);
    const observe = (prototype, method, event) => {
        const original = prototype[method];
        prototype[method] = async function (...args) {
            record(event, this._filesystemFeatureDisabled);
            return original.apply(this, args);
        };
    };
    const configure = FileManagerWorker.prototype.applicationConfigChanged;
    FileManagerWorker.prototype.applicationConfigChanged = async function (config) {
        await configure.call(this, config);
        record('directories', config.entries?.map((entry) => entry.root));
    };
    observe(FileManagerWorker.prototype, 'initialize', 'initialize');
    observe(FileManagerWorker.prototype, '_acquireScanLock', 'scan-lock');
    observe(FSStorage.prototype, 'initialize', 'open');
    observe(FSStorage.prototype, 'initializeReadonly', 'open-readonly');
}
`);
    const routes = [
        { args: [], route: 'tui' },
        { args: ['-c', 'synthetic'], route: 'command' },
        { args: ['--headless', '-c', 'synthetic'], route: 'headless' },
        { args: ['--resume', 'synthetic'], route: 'resume' }
    ];
    for (const { args, route } of routes) {
        const profile = path.join(root, route);
        fs.mkdirSync(profile);
        const interactive = route === 'tui';
        const scanRoot = path.join(profile, 'scan-me');
        fs.mkdirSync(scanRoot);
        fs.writeFileSync(
            path.join(profile, 'setting.json'),
            JSON.stringify({
                providers: [{ name: 'synthetic', base_url: 'http://127.0.0.1:1', api_key: 'synthetic' }],
                models: [{ alias: 'B', provider_name: 'synthetic', model_name: 'B' }],
                default_model: 'B',
                applications: { filemgr: { entries: interactive ? [] : [{ root: scanRoot }] } }
            })
        );
        const events = path.join(profile, 'events.jsonl');
        const child = createRequire(import.meta.url)('node-pty').spawn(
            process.execPath,
            ['--import', 'tsx', '--import', preload, source, '--workspace', profile, '--language', 'en-US', ...args],
            {
                cwd: process.cwd(),
                env: {
                    ...process.env,
                    OPENDESK_CONFIG_DIRECTORY: profile,
                    OPENDDESK_CONFIG_DIRECTORY: '',
                    CLI_FILEMGR_EVENTS: events,
                    CLI_CHECK_INTERACTIVE: interactive ? '1' : ''
                },
                cols: 100,
                rows: 30,
                name: 'xterm-256color'
            }
        );
        let output = '';
        child.onData((data: string) => {
            output = (output + data.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')).slice(-8000);
        });
        const exited = new Promise((resolve) => child.onExit(resolve));
        const readEvents = (): Array<[string, unknown]> =>
            fs.existsSync(events)
                ? fs
                      .readFileSync(events, 'utf8')
                      .trim()
                      .split('\n')
                      .filter(Boolean)
                      .map((line) => JSON.parse(line))
                : [];
        const waitFor = async (condition: () => boolean, description: string, timeout = 30000) => {
            const deadline = performance.now() + timeout;
            while (!condition()) {
                assert.ok(
                    performance.now() < deadline,
                    description + '\n' + JSON.stringify(readEvents()) + '\n' + output
                );
                await new Promise((resolve) => setTimeout(resolve, 50));
            }
        };
        const press = async (keys: string) => {
            child.write(keys);
            await new Promise((resolve) => setTimeout(resolve, 120));
        };
        const hasEvent = (event: string, value?: unknown) =>
            readEvents().some(
                ([key, recorded]) =>
                    key === event && (value === undefined || JSON.stringify(recorded) === JSON.stringify(value))
            );
        try {
            await waitFor(() => hasEvent('route', route) && hasEvent('initialize') && hasEvent('tools'), route);
            if (interactive) {
                await waitFor(
                    () => hasEvent('file-tools', ['success', 'success', true]),
                    'read and write via CLI tools'
                );
                child.write('@workspace-note');
                await waitFor(() => output.includes('workspace-note-completion.txt'), 'workspace @ completion');
                await press('\x1b');
                await press('\x15');
                await press('/config ');
                await press('\r');
                await waitFor(() => output.includes('File Scan Config'), 'config menu');
                for (let index = 0; index < 24 && !/→\s*📦\s*File Scan Config/.test(output); index++) {
                    await press('\x1b[B');
                }
                assert.match(output, /→\s*📦\s*File Scan Config/);
                child.write('\r');
                await waitFor(() => output.includes('+ Add New Directory'), 'file scan settings');
                child.write('\r');
                await waitFor(() => output.includes('Enter directory path to scan'), 'directory input');
                await press('\x05');
                await press('\x15');
                await press(scanRoot);
                await press('\r');
                await waitFor(() => hasEvent('directories', [scanRoot]), 'worker applied saved scan directory');
                const settings = JSON.parse(fs.readFileSync(path.join(profile, 'setting.json'), 'utf8'));
                assert.deepEqual(
                    settings.applications.filemgr.entries.map(({ root }: { root: string }) => root),
                    [scanRoot]
                );
                await press('\x1b');
                await press('\x1b');
                await press('/fs-status ');
                await press('\r');
                await waitFor(() => /状态:.*Disabled/.test(output), '/fs-status displays disabled');
            }
            const observed = readEvents();
            assert.deepEqual(
                observed.filter(([event]) => event === 'snapshot'),
                [['snapshot', ['filesystem']]]
            );
            assert.deepEqual(
                observed.filter(([event]) => event === 'initialize'),
                [['initialize', true]]
            );
            assert.deepEqual(
                observed.filter(([event]) => ['scan-lock', 'open', 'open-readonly'].includes(event)),
                []
            );
            const tools = observed.find(([event]) => event === 'tools')?.[1] as string[];
            assert.ok(tools.includes('readFile') && tools.includes('writeFile'), JSON.stringify(tools));
            assert.ok(!tools.includes('semanticSearch'));
        } finally {
            child.kill('SIGTERM');
            const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
            await exited;
            clearTimeout(timer);
        }
    }
});
