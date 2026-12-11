import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test, type TestContext } from 'node:test';
import {
    INSPIRATION_PREVIEW_HOST,
    InspirationPreviewManager
} from '../../../../main/applications/inspiration/preview-manager.js';
import type { InspirationPreviewTarget } from '../../../../main/applications/inspiration/contracts.js';
import { InspirationError } from '../../../../main/applications/inspiration/prepare.js';

/**
 * 运行态预览进程管理：用真实的小型 node 脚本起一个监听 HOST/PORT 的 http 服务，
 * 走真实的端口轮询；pickPort / findExecutable 注入桩，resolveTarget 用假实现，
 * 不依赖案例目录。每个用例结束时必须确认预览进程全部退出，不留孤儿进程。
 */

type PreviewEntry = InspirationPreviewTarget['entry'];
/** file 条目不允许交给预览管理器：这里只用来构造「传错类型」的输入 */
type FileEntry = { type: 'file'; title: Record<string, string>; description: Record<string, string>; path: string };
type ExecutableFinder = (name: string) => string | null;

interface ServerInfo {
    pid: number;
    cwd: string;
    args: string[];
    host: string | null;
    port: string | null;
    runAsNode: string | null;
    execPath: string;
    url?: string;
}

// 启动即把自己的运行信息落盘，监听 HOST/PORT；每个请求原样返回这些信息供用例断言
const SERVER_SCRIPT = `
const fs = require('node:fs');
const http = require('node:http');
const info = {
    pid: process.pid,
    cwd: process.cwd(),
    args: process.argv.slice(2),
    host: process.env.HOST ?? null,
    port: process.env.PORT ?? null,
    runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null,
    execPath: process.execPath
};
fs.appendFileSync('started.jsonl', JSON.stringify(info) + '\\n');
http.createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ ...info, url: request.url }));
}).listen(Number(process.env.PORT), process.env.HOST);
`;

// 拉起后一直空转且不监听端口：模拟启动超时
const IDLE_SCRIPT = `
require('node:fs').appendFileSync('started.jsonl', JSON.stringify({ pid: process.pid }) + '\\n');
setInterval(() => {}, 1000);
`;

// 监听端口前往 stdout 写入远超管道缓冲区的日志（如构建工具的启动横幅）
const CHATTY_SCRIPT = `
const fs = require('node:fs');
fs.appendFileSync('started.jsonl', JSON.stringify({ pid: process.pid }) + '\\n');
const banner = 'x'.repeat(64 * 1024) + '\\n';
for (let round = 0; round < 16; round += 1) {
    process.stdout.write(banner);
}
require('node:http').createServer((request, response) => response.end('ready')).listen(Number(process.env.PORT), process.env.HOST);
`;

// command 条目用的脚本：把参数与环境变量写到 info.json 后退出
const INFO_SCRIPT = `
require('node:fs').writeFileSync('info.json', JSON.stringify({
    cwd: process.cwd(),
    args: process.argv.slice(2),
    host: process.env.HOST ?? null,
    port: process.env.PORT ?? null,
    runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null,
    execPath: process.execPath
}));
`;

const roots: string[] = [];
const managers: InspirationPreviewManager[] = [];
const pids = new Set<number>();

function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

async function waitDead(pid: number): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
        if (!isAlive(pid)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Preview process ${pid} is still running`);
}

function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, INSPIRATION_PREVIEW_HOST, () => {
            const address = server.address();
            const port = typeof address === 'object' && address ? address.port : 0;
            server.close(() => (port ? resolve(port) : reject(new Error('No port available'))));
        });
    });
}

function webEntry(
    args = 'server.cjs ${PORT} --host ${HOST}',
    previewUrl = 'http://${HOST}:${PORT}/index.html'
): PreviewEntry {
    return {
        type: 'web',
        title: { 'zh-CN': '实时预览', 'en-US': 'Live preview' },
        description: { 'zh-CN': '内嵌显示的本地网页', 'en-US': 'Local page shown inside the detail view' },
        interpreter: 'node',
        args,
        previewUrl
    };
}

function commandEntry(
    args = 'info.cjs --case "a b" --token ${PORT}',
    interpreter: 'node' | 'python' = 'node'
): PreviewEntry {
    return {
        type: 'command',
        title: { 'zh-CN': '打开', 'en-US': 'Open' },
        description: { 'zh-CN': '运行案例自带工具', 'en-US': 'Runs the tool shipped with the case' },
        interpreter,
        args
    };
}

async function harness(options: { findExecutable?: ExecutableFinder } = {}) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'opendesk-inspiration-preview-'));
    roots.push(directory);
    for (const [name, content] of [
        ['server.cjs', SERVER_SCRIPT],
        ['idle.cjs', IDLE_SCRIPT],
        ['chatty.cjs', CHATTY_SCRIPT],
        ['exit.cjs', 'process.exit(1);\n'],
        ['info.cjs', INFO_SCRIPT]
    ]) {
        await fs.writeFile(path.join(directory, name), content);
    }
    const targets = new Map<string, PreviewEntry | FileEntry>();
    const resolved: Array<[string, number]> = [];
    const ports: number[] = [];
    const manager = new InspirationPreviewManager({
        resolveTarget: async (caseId, entryIndex) => {
            resolved.push([caseId, entryIndex]);
            const entry = targets.get(`${caseId}#${entryIndex}`);
            if (!entry) throw new InspirationError('invalidAsset');
            // file 条目是被测的非法输入：管理器必须在启动进程前拒绝它
            return { directory, entry: entry as PreviewEntry };
        },
        pickPort: async () => {
            const port = await freePort();
            ports.push(port);
            return port;
        },
        findExecutable: options.findExecutable ?? ((name) => (name === 'node' ? process.execPath : null))
    });
    managers.push(manager);
    return {
        directory,
        manager,
        targets,
        resolved,
        ports,
        /** 已退出的预览进程也会保留在 started.jsonl 中：行数即实际拉起的进程数 */
        started: async (): Promise<ServerInfo[]> => {
            let raw = '';
            try {
                raw = await fs.readFile(path.join(directory, 'started.jsonl'), 'utf8');
            } catch {
                return [];
            }
            const infos = raw
                .split('\n')
                .filter(Boolean)
                .map((line) => JSON.parse(line) as ServerInfo);
            for (const info of infos) pids.add(info.pid);
            return infos;
        },
        probe: async (url: string): Promise<ServerInfo & { url: string }> => {
            const response = await fetch(url);
            assert.equal(response.status, 200);
            const info = (await response.json()) as ServerInfo & { url: string };
            pids.add(info.pid);
            return info;
        }
    };
}

// 接管了定时器的用例里也要能等真实事件：轮询一律用加载时记下的真实 setTimeout
const realSetTimeout = globalThis.setTimeout;

async function waitFor<T>(read: () => Promise<T | undefined>, message: string): Promise<T> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
        const value = await read();
        if (value !== undefined) return value;
        await new Promise((resolve) => realSetTimeout(resolve, 50));
    }
    throw new Error(message);
}

afterEach(async () => {
    for (const manager of managers.splice(0)) manager.stopAll();
    for (const root of roots) {
        let raw = '';
        try {
            raw = await fs.readFile(path.join(root, 'started.jsonl'), 'utf8');
        } catch {
            // 用例没有拉起过预览进程
        }
        for (const line of raw.split('\n').filter(Boolean)) pids.add((JSON.parse(line) as ServerInfo).pid);
    }
    for (const pid of pids) {
        if (isAlive(pid)) {
            try {
                process.kill(pid);
            } catch {
                // 进程刚好退出
            }
        }
    }
    for (const pid of pids) {
        try {
            await waitDead(pid);
        } catch {
            // 仍存活的进程在下面的删目录失败中会再次暴露
        }
    }
    pids.clear();
    for (const root of roots.splice(0)) {
        await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});

// ── 启动与占位符 ─────────────────────────────────────────────────────────

test('start launches the preview server in the case directory and returns the loopback url', async () => {
    const h = await harness();
    h.targets.set('case-a#0', webEntry());

    const { url } = await h.manager.start('case-a', 0);

    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/index\.html$/);
    const port = Number(/:(\d+)\//.exec(url)![1]);
    assert.equal(INSPIRATION_PREVIEW_HOST, '127.0.0.1');
    // 案例脚本拿到的是真实监听信息：cwd 为案例目录，参数中的占位符已替换，HOST/PORT 同时经环境变量注入
    const info = await h.probe(url);
    assert.equal(info.url, '/index.html');
    assert.equal(await fs.realpath(info.cwd), await fs.realpath(h.directory));
    // process.argv[1] 是脚本路径，这里只比较传给脚本的参数
    assert.deepEqual(info.args, [String(port), '--host', '127.0.0.1']);
    assert.equal(info.host, '127.0.0.1');
    assert.equal(info.port, String(port));
    assert.equal(info.runAsNode, null);
    assert.equal(info.execPath, process.execPath);
    assert.deepEqual(h.resolved, [['case-a', 0]]);
    assert.deepEqual(h.ports, [port]);
    assert.equal((await h.started()).length, 1);
});

test('repeated and concurrent starts of the same entry reuse the running preview server', async () => {
    const h = await harness();
    h.targets.set('case-a#0', webEntry());
    h.targets.set('case-a#1', webEntry('server.cjs ${PORT}', 'http://${HOST}:${PORT}/second.html'));

    const [first, second] = await Promise.all([h.manager.start('case-a', 0), h.manager.start('case-a', 0)]);
    assert.equal(first.url, second.url);
    assert.equal((await h.manager.start('case-a', 0)).url, first.url);
    assert.equal((await h.started()).length, 1);
    // 不同预览条目各起一个进程、各用一个端口
    const other = await h.manager.start('case-a', 1);
    assert.notEqual(other.url, first.url);
    assert.match(other.url, /\/second\.html$/);
    assert.equal((await h.probe(other.url)).url, '/second.html');
    assert.equal((await h.started()).length, 2);
    assert.notEqual(h.ports[0], h.ports[1]);
});

test('file entries and unknown preview indexes are rejected before a process is started', async () => {
    const h = await harness();
    h.targets.set('case-a#0', {
        type: 'file',
        title: { 'zh-CN': '报告', 'en-US': 'Report' },
        description: { 'zh-CN': '示例报告预览', 'en-US': 'Sample report preview' },
        path: 'a.html'
    });
    h.targets.set('case-a#1', commandEntry());

    await assert.rejects(h.manager.start('case-a', 0), { code: 'invalidAsset' });
    await assert.rejects(h.manager.start('case-a', 1), { code: 'invalidAsset' });
    await assert.rejects(h.manager.start('case-a', 7), { code: 'invalidAsset' });
    assert.deepEqual(h.ports, []);
    assert.deepEqual(await h.started(), []);
});

// ── 启动失败与回收 ───────────────────────────────────────────────────────

test('a preview server that exits before listening fails with previewStartFailed', async () => {
    const h = await harness();
    h.targets.set('case-a#0', webEntry('exit.cjs'));

    await assert.rejects(h.manager.start('case-a', 0), { code: 'previewStartFailed' });
    // 启动失败不会留下会话：再次调用会重新尝试拉起
    await assert.rejects(h.manager.start('case-a', 0), { code: 'previewStartFailed' });
    assert.equal(h.resolved.length, 2);
});

test('a preview server that never listens times out with previewStartFailed', async (context: TestContext) => {
    const h = await harness();
    h.targets.set('case-a#0', webEntry('idle.cjs'));
    // 启动超时按 15 秒计：用模拟时钟推进，真实等待会拖慢测试
    context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const starting = h.manager.start('case-a', 0);
    // 先挂上断言再推进时钟：启动失败发生在时钟推进过程中，晚挂会变成未处理的拒绝
    const outcome = assert.rejects(starting, { code: 'previewStartFailed' });
    // 进程真正跑起来（写出 started.jsonl）需要真实时间：先等它启动再推进时钟，
    // 否则系统负载高时它还没启动就被「超时」回收，后面的断言拿不到进程
    await waitFor(async () => (await h.started())[0], 'Idle preview was not started');
    // 一直推进到启动失败为止：每格之间让出事件循环，真实的端口探测才有机会完成
    let settled = false;
    void starting.then(
        () => {
            settled = true;
        },
        () => {
            settled = true;
        }
    );
    for (let step = 0; step < 400 && !settled; step += 1) {
        context.mock.timers.tick(200);
        await new Promise((resolve) => setImmediate(resolve));
    }
    assert.ok(settled, 'Preview start did not fail within the advanced clock');
    await outcome;
    context.mock.timers.reset();
    // 超时的进程被回收，后续可以重新启动
    const [idle] = await h.started();
    assert.ok(idle);
    await waitDead(idle.pid);
});

test('a preview server that logs heavily to stdout before listening still starts', async () => {
    const h = await harness();
    h.targets.set('case-a#0', webEntry('chatty.cjs ${PORT} --host ${HOST}'));

    const { url } = await h.manager.start('case-a', 0);

    // 预览进程的 stdout 必须被持续读取：否则管道写满后，写启动日志的进程会卡住而永远不监听端口
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'ready');
});

test('the idle sweep reclaims a preview that stopped receiving heartbeats', async () => {
    const h = await harness();
    h.targets.set('case-a#0', webEntry());
    const { url } = await h.manager.start('case-a', 0);
    const startedAt = Date.now();
    const [first] = await h.started();
    assert.ok(first);

    // 空闲未满 5 分钟：保留会话，再次打开不会重新拉起
    h.manager.sweep(startedAt + 4 * 60_000);
    assert.equal((await h.manager.start('case-a', 0)).url, url);
    assert.equal((await h.started()).length, 1);
    // 空闲满 5 分钟：回收进程，再次打开按新进程启动
    h.manager.sweep(startedAt + 5 * 60_000 + 1000);
    await waitDead(first.pid);
    await h.manager.start('case-a', 0);
    assert.equal((await h.started()).length, 2);
});

test('heartbeats postpone the idle sweep', async (context: TestContext) => {
    const h = await harness();
    h.targets.set('case-a#0', webEntry());
    context.mock.timers.enable({ apis: ['Date'] });
    const { url } = await h.manager.start('case-a', 0);
    const [first] = await h.started();
    assert.ok(first);

    context.mock.timers.tick(4 * 60_000);
    h.manager.heartbeat('case-a', 0);
    // 距最近一次心跳 4 分钟：即使距启动已 8 分钟也保留
    context.mock.timers.tick(4 * 60_000);
    h.manager.sweep(Date.now());
    assert.equal((await h.manager.start('case-a', 0)).url, url);
    assert.equal((await h.started()).length, 1);
    // 距最近一次心跳满 5 分钟：回收
    context.mock.timers.tick(2 * 60_000);
    h.manager.sweep(Date.now());
    context.mock.timers.reset();
    await waitDead(first.pid);
    await h.manager.start('case-a', 0);
    assert.equal((await h.started()).length, 2);
});

test('the periodic sweeper reclaims previews once the idle window elapses', async (context: TestContext) => {
    const h = await harness();
    h.targets.set('case-a#0', webEntry());
    context.mock.timers.enable({ apis: ['setInterval', 'Date'] });
    await h.manager.start('case-a', 0);
    const [first] = await h.started();
    assert.ok(first);

    // 渲染层不再发心跳：定时清扫在空闲满 5 分钟时回收进程
    for (let step = 0; step < 9; step += 1) context.mock.timers.tick(30_000);
    assert.ok(isAlive(first.pid));
    context.mock.timers.tick(30_000);
    context.mock.timers.reset();
    await waitDead(first.pid);
});

test('a preview process that exits on its own is replaced on the next start', async () => {
    const h = await harness();
    h.targets.set('case-a#0', webEntry());
    await h.manager.start('case-a', 0);
    const [first] = await h.started();
    assert.ok(first);

    process.kill(first.pid);
    await waitDead(first.pid);
    // 退出事件到达后会话被移除，再次打开重新拉起；事件到达前短暂复用旧会话属于正常时序
    await waitFor(async () => {
        await h.manager.start('case-a', 0);
        return (await h.started()).length === 2 ? true : undefined;
    }, 'Preview was not restarted after its process exited');
});

test('stopCase stops every preview of that case while other cases keep running', async () => {
    const h = await harness();
    h.targets.set('case-a#0', webEntry());
    h.targets.set('case-a#1', webEntry());
    h.targets.set('case-b#0', webEntry());
    await Promise.all([h.manager.start('case-a', 0), h.manager.start('case-a', 1), h.manager.start('case-b', 0)]);
    const [first, second, other] = await h.started();
    assert.ok(first && second && other);

    h.manager.stopCase('case-a');
    await Promise.all([waitDead(first.pid), waitDead(second.pid)]);
    assert.ok(isAlive(other.pid));
    // case-b 的会话仍在：复用而不重新拉起
    await h.manager.start('case-b', 0);
    assert.equal((await h.started()).length, 3);
    h.manager.stopAll();
    await waitDead(other.pid);
    assert.equal((await h.started()).length, 3);
});

// ── 解释器查找 ───────────────────────────────────────────────────────────

test('node previews fall back to the bundled Electron runtime when node is not on PATH', async () => {
    const h = await harness({ findExecutable: () => null });
    h.targets.set('case-a#0', webEntry());

    const { url } = await h.manager.start('case-a', 0);

    // 没装 Node 的机器用 Electron 自带的运行时执行案例脚本，并声明以 Node 模式运行
    const info = await h.probe(url);
    assert.equal(info.execPath, process.execPath);
    assert.equal(info.runAsNode, '1');
    assert.deepEqual(info.args, [String(h.ports[0]), '--host', '127.0.0.1']);
});

test('python previews prefer python, then python3, and fail with interpreterNotFound otherwise', async () => {
    const requested: string[] = [];
    const h = await harness({
        findExecutable: (name) => {
            requested.push(name);
            return name === 'python3' ? process.execPath : null;
        }
    });
    h.targets.set('case-a#0', { ...webEntry('server.cjs ${PORT}'), interpreter: 'python' });

    const { url } = await h.manager.start('case-a', 0);
    assert.equal((await h.probe(url)).port, String(h.ports[0]));
    assert.deepEqual(requested, ['python', 'python3']);

    const missing = await harness({ findExecutable: () => null });
    missing.targets.set('case-b#0', { ...webEntry('server.cjs ${PORT}'), interpreter: 'python' });
    missing.targets.set('case-b#1', commandEntry('info.cjs', 'python'));
    await assert.rejects(missing.manager.start('case-b', 0), { code: 'interpreterNotFound' });
    await assert.rejects(missing.manager.runCommand('case-b', 1), { code: 'interpreterNotFound' });
    assert.deepEqual(await missing.started(), []);
});

// ── command 条目 ─────────────────────────────────────────────────────────

interface CommandInfo {
    cwd: string;
    args: string[];
    host: string | null;
    port: string | null;
}

async function readInfoFile(directory: string): Promise<CommandInfo | undefined> {
    try {
        return JSON.parse(await fs.readFile(path.join(directory, 'info.json'), 'utf8')) as CommandInfo;
    } catch {
        return undefined;
    }
}

test('runCommand allocates a port and passes HOST and PORT to command entries like web entries', async () => {
    const h = await harness();
    h.targets.set('case-a#0', commandEntry());
    h.targets.set('case-a#1', webEntry());

    await h.manager.runCommand('case-a', 0);

    const info = await waitFor(() => readInfoFile(h.directory), 'Preview command did not run');
    assert.equal(await fs.realpath(info.cwd), await fs.realpath(h.directory));
    // 与 web 条目同口径：分配端口，占位符替换为实际值并注入 HOST/PORT 环境变量；参数按引号切分且不经 shell
    assert.deepEqual(info.args, ['--case', 'a b', '--token', String(h.ports[0])]);
    assert.equal(info.host, INSPIRATION_PREVIEW_HOST);
    assert.equal(info.port, String(h.ports[0]));
    assert.equal(h.ports.length, 1);
    // web 条目不能当命令执行，未知下标同样拒绝，且不会为被拒绝的调用分配端口
    await assert.rejects(h.manager.runCommand('case-a', 1), { code: 'invalidAsset' });
    await assert.rejects(h.manager.runCommand('case-a', 9), { code: 'invalidAsset' });
    assert.equal(h.ports.length, 1);
});

test('a command whose interpreter cannot be started fails with commandStartFailed', async () => {
    const h = await harness({ findExecutable: () => path.join(os.tmpdir(), 'opendesk-missing-interpreter.exe') });
    h.targets.set('case-a#0', commandEntry());
    h.targets.set('case-a#1', webEntry());

    await assert.rejects(h.manager.runCommand('case-a', 0), { code: 'commandStartFailed' });
    // web 预览的解释器无法启动同样按启动失败处理，且不会留下会话
    await assert.rejects(h.manager.start('case-a', 1), { code: 'previewStartFailed' });
    assert.equal(await readInfoFile(h.directory), undefined);
});
