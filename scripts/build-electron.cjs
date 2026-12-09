#!/usr/bin/env node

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

/**
 * 并行驱动 electron-vite 构建。
 *
 * electron-vite 的 `build` 会按 main → preload → renderer 顺序串行构建三个环境，
 * 而 rollup 的 transform + render 是单线程的：renderer 一个进程就要跑 ~40s。
 * 这里用 electron.vite.config.ts 里的 OPENDESK_VITE_TARGET / OPENDESK_VITE_GROUP
 * 把构建拆成多个进程同时跑：
 *
 *   - main + preload 一个进程（preload 只有 ~0.3s，且与 main 共享构建环境）；
 *   - renderer 按 entry 拆成 5 个进程：OpenDesk 自身的 7 个页面一组，slides / word /
 *     sheets / pdf 四个 office 编辑器各一组（它们的模块图基本不相交，sheets 最重
 *     ~16s，OpenDesk 页面组 ~16s）。
 *
 * 拆分只改变“谁在哪个进程里打包”，产物仍写进同一个 dist/renderer：chunk 文件名带
 * content hash，同名即同内容，跨进程不会互相覆盖出脏数据；代价是两个进程各自需要的
 * 公共依赖会各打一份，dist 体积略增。
 *
 * 回退：内存或核数吃紧的机器用 OPENDESK_BUILD_SEQUENTIAL=1，脚本会退回单进程顺序
 * 构建；核数少于 6 时自动串行，核数少于 12 时只做 main / renderer 两路拆分，避免
 * 抢占导致反而更慢。
 *
 * 堆参数：rollup 打包会产生大量短命对象（AST、字符串），CPU profile 里 GC 约占
 * renderer 构建时长的 20%。放大新生代（--max-semi-space-size）后实测 renderer
 * 41.5s → 35.5s、main 22.4s → 21.2s。取值按物理内存量级选择，小内存机器不加。
 */

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ELECTRON_VITE_BIN = path.join(ROOT, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js');
const MIN_CORES_FOR_PARALLEL = 6;
const MIN_CORES_FOR_RENDERER_SPLIT = 12;
/**
 * renderer 按 entry 拆分后的最小内存（GB）。
 * 拆成 6 路后同时有 6 个 rollup 各持一份 AST 与 chunk 缓冲，单路峰值约 1.5GB
 * （老生代 ~1.2GB + semi-space×3），6 路合计 ~9GB，再加 office 子构建 ~10GB。
 * 门槛取 24GB 是为了给系统和其他程序留足余量：16GB 机器上 6 路会占到 60%+，
 * 一旦同时开着 IDE / 浏览器就会开始 swap，反而比 2 路更慢。
 */
const MIN_MEM_FOR_RENDERER_SPLIT_GB = 24;

const OFFICE_PACKAGE_DIR = path.join(ROOT, 'node_modules', '@bitclub.ai', 'opendesk-office');
const OFFICE_CACHE_ROOT = path.join(ROOT, 'node_modules', '.cache', 'opendesk-office-main');
const OFFICE_CACHE_SIGNATURE = path.join(OFFICE_CACHE_ROOT, 'signature.json');
/** 缓存完成标记：产物写完后才落盘，避免中断留下半个缓存被当成命中 */
const OFFICE_CACHE_COMPLETE = path.join(OFFICE_CACHE_ROOT, 'build', '.complete');

/**
 * 构建锁。两次构建同时跑会互相 rmSync 掉对方的 dist 与 office 缓存目录，
 * 还会往同一个 outDir 写产物，最终得到"成功但内容错乱"的 dist。
 * 用 O_EXCL 创建锁文件，内容是 pid，便于判断持有者是否还活着。
 */
const BUILD_LOCK = path.join(ROOT, 'node_modules', '.cache', 'opendesk-build.lock');

/** office 三个预构建大包在缓存里的入口文件名（对应 electron.vite.config.ts 的 OFFICE_MAIN_ENTRIES 键） */
const OFFICE_MAIN_ENTRY_NAMES = {
    'opendesk-office-slides-main': true,
    'opendesk-office-word-main': true,
    'opendesk-office-sheets-main': true
};

/** renderer 的 entry 分组，逗号分隔的 entry 名（见 electron.vite.config.ts） */
const RENDERER_GROUPS = [
    'index,application,application_window,logview_window,floatpage,quickcapture_overlay,task_status_widget',
    'slides_editor',
    'word_editor',
    'sheets_editor',
    'pdf_editor'
];

const extraArgs = process.argv.slice(2);

/**
 * 本脚本只用于出发布包，压缩完全依赖 `mode === 'production'`。
 * 如果调用方透传了 `--mode <其它值>`，electron-vite 会用它覆盖默认 production，
 * 于是 isProd 变 false、parallelMinify 整体不启用，产物是未压缩的 —— 但构建仍显示
 * 成功，很容易被打进发布包。这里直接拒绝，而不是静默产出。
 */
function rejectNonProductionMode(args) {
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        let value;
        if (arg.startsWith('--mode=')) {
            value = arg.slice('--mode='.length);
        } else if (arg === '--mode') {
            const next = args[i + 1];
            // 后面跟的是另一个 flag 或没有值，都算误用
            value = next === undefined || next.startsWith('-') ? '' : next;
        } else {
            continue;
        }
        if (value === 'production') continue;
        console.error(
            `[build] 不支持 --mode ${value === '' ? '(空)' : value}：本脚本只产出生产构建，` +
                `传非 production 的 mode 会跳过全部压缩。`
        );
        process.exit(1);
    }
}

rejectNonProductionMode(extraArgs);

/** 已启动的子进程，供信号处理统一清理（必须在信号注册之前声明，否则是 TDZ） */
const children = new Set();

/** 是否持有构建锁 */
let holdingLock = false;

/**
 * 获取构建锁。抢不到就报错退出，不排队：排队会让第二次构建在第一次清空 dist 之后
 * 才开始写，同样会踩到彼此的中间状态。
 * 持有者进程已经不在（崩溃 / 被 kill -9）时视为陈旧锁，直接接管。
 */
function acquireBuildLock() {
    fs.mkdirSync(path.dirname(BUILD_LOCK), { recursive: true });
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            fs.writeFileSync(BUILD_LOCK, String(process.pid), { flag: 'wx' });
            holdingLock = true;
            return;
        } catch (error) {
            if (error.code !== 'EEXIST') throw error;
        }
        // EEXIST 之后锁文件可能已被持有者自己删掉（构建刚好结束），读它会抛 ENOENT。
        // 这不是错误，直接进入下一轮重试即可。
        let owner;
        try {
            owner = Number.parseInt(fs.readFileSync(BUILD_LOCK, 'utf8').trim(), 10);
        } catch (error) {
            if (error.code === 'ENOENT') continue;
            throw error;
        }
        if (Number.isFinite(owner) && isProcessAlive(owner)) {
            throw new Error(
                `另一个构建正在进行（pid ${owner}）。它会清空并重写 dist，两个构建同时跑会产出错乱的产物。` +
                    `请等它结束，或确认锁文件已过期后删除：${BUILD_LOCK}`
            );
        }
        // 陈旧锁：持有者已不在
        fs.rmSync(BUILD_LOCK, { force: true });
    }
    throw new Error(`无法获取构建锁：${BUILD_LOCK}`);
}

function isProcessAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        // EPERM 说明进程存在但没有权限发信号
        return error.code === 'EPERM';
    }
}

function releaseBuildLock() {
    if (!holdingLock) return;
    holdingLock = false;
    try {
        fs.rmSync(BUILD_LOCK, { force: true });
    } catch {
        // 锁文件已不存在，忽略
    }
}

/**
 * Ctrl+C 时父进程直接退出，但并行构建有 6 个子进程在写同一个 dist。
 * 不主动杀会留下孤儿进程继续占 CPU 并写出半成品产物，所以统一 kill 后再退出。
 *
 * 不能发完信号就立刻 exit：子进程可能还在写文件，父进程先退出会让它们变成孤儿
 * 继续跑。这里等它们真正退出（最多 3s），超时再 SIGKILL 兜底。
 * 注意这是信号处理器，不能 await，只能用同步等待 + 定时器组合。
 */
function killChildren(exitCode) {
    if (children.size === 0) {
        releaseBuildLock();
        process.exit(exitCode);
    }
    // 必须先快照：下面为了解除引用会 clear()，而 SIGKILL 兜底要 3 秒后才执行，
    // 那时若还遍历 children 就是空集合，兜底等于失效。
    const targets = [...children];
    children.clear();
    let pending = targets.length;
    const finish = () => {
        releaseBuildLock();
        process.exit(exitCode);
    };
    const force = setTimeout(() => {
        for (const child of targets) {
            try {
                child.kill('SIGKILL');
            } catch {
                // 已退出
            }
        }
        finish();
    }, 3000);
    const settle = () => {
        pending -= 1;
        if (pending <= 0) {
            clearTimeout(force);
            finish();
        }
    };
    for (const child of targets) {
        child.once('exit', settle);
        try {
            child.kill('SIGTERM');
        } catch {
            // 进程可能已经退出，exit 回调不会再触发，这里直接扣减
            settle();
        }
    }
}

// Ctrl+C / 被终端杀掉时，把已启动的子进程一起收掉，避免它们变成孤儿继续写 dist
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => killChildren(1));
}

/** 按物理内存决定新生代大小（MB），返回空数组表示沿用 Node 默认值 */
function resolveHeapArgs() {
    const totalGb = os.totalmem() / 1024 ** 3;
    const semiSpaceMb = totalGb >= 16 ? 128 : totalGb >= 8 ? 96 : totalGb >= 4 ? 64 : 0;
    return semiSpaceMb ? [`--max-semi-space-size=${semiSpaceMb}`] : [];
}

/**
 * 可用的并行核数。用 availableParallelism 而不是 os.cpus().length：
 * 后者在容器 / cgroup 受限或亲和性被限制时会高估，导致按错误核数切分进程。
 */
function availableCores() {
    return typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
}

/**
 * 每个子进程分到的 minify 线程数。
 *
 * 分组并行时同时有 1（main）+ N（renderer 分组）个进程在压，每进程再开满线程就会
 * 互相抢占：12~16 核机器上固定 4 线程会超订到 1.3~1.8 倍。这里按「总核数 ÷ 并发进程数」
 * 分配并留出余量。
 *
 * 下限是 1：12 核 6 路并行时 floor(12/6)=2 刚好够，冷缓存时 office 子构建也在跑变成
 * floor(12/7)=1，硬性抬到 2 会让总线程 14 > 12 反而超订。宁可单进程只给 1 个 minify
 * 线程，也不超订总核数。并发进程数本身由调用方保证不超过核数（见 main）。
 */
function resolveMinifyThreads(cores, concurrentProcesses) {
    const share = Math.floor(cores / Math.max(1, concurrentProcesses));
    return Math.max(1, Math.min(8, share));
}

/** 递归列出目录下所有文件（跳过嵌套的 node_modules） */
function walkFiles(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name !== 'node_modules') walkFiles(full, out);
        } else {
            out.push(full);
        }
    }
    return out;
}

/**
 * office 预构建大包的缓存签名。
 *
 * 三个大包合计 89MB，只有升级 / 重装 @bitclub.ai/opendesk-office 才会变，
 * 但 main 每次构建都要重新 parse + tree-shake 它们（实测 transform+render 27s 里占 21s）。
 * 这里用「整包文件内容哈希 + 本仓库会影响产物的配置哈希」做键：内容哈希比 mtime 可靠
 * （npm 重装会把 mtime 全改写），读 89MB 约 220ms，远小于重建的 26s。
 *
 * 范围之外还有两处会改产物、必须显式计入的输入：
 *   - harfbuzzjs 提供的 wasm 资产：office 的 vite 插件直接按它解析路径原样复制进产物，
 *     而它装在项目根的 node_modules 里，不在上面的整包遍历范围内（按内容哈希计入）；
 *   - 包的嵌套 node_modules 里有 acorn / numfmt 等会被打进产物的依赖，walkFiles
 *     刻意跳过嵌套 node_modules，所以用 npm 的 lockfile 覆盖它们。
 */
function officeCacheSignature() {
    if (!fs.existsSync(OFFICE_PACKAGE_DIR)) return null;
    const hash = crypto.createHash('sha256');
    const files = [];
    walkFiles(OFFICE_PACKAGE_DIR, files);
    files.sort();
    for (const file of files) {
        hash.update(path.relative(OFFICE_PACKAGE_DIR, file));
        hash.update(fs.readFileSync(file));
    }
    // 产物还会受这些影响：配置本身、外置插件的搬运规则、压缩插件的参数与 worker 实现、
    // esbuild / node 版本。外置插件必须计入：缓存目录里有什么由它决定搬什么，规则一改
    // 旧缓存就会搬出缺件的产物，而缓存签名却没变。
    hash.update(fs.readFileSync(path.join(__dirname, '..', 'electron.vite.config.ts')));
    hash.update(fs.readFileSync(path.join(__dirname, 'vite-office-prebuilt.ts')));
    hash.update(fs.readFileSync(path.join(__dirname, 'vite-parallel-minify.ts')));
    hash.update(fs.readFileSync(path.join(__dirname, 'vite-parallel-minify-worker.cjs')));
    hash.update(JSON.stringify(process.versions));
    // 宿主提供的依赖与嵌套依赖：用各自的 package.json + lockfile 做轻量指纹。
    // 读整包体积太大（嵌套 113MB），版本号一变就说明依赖树动过，足以让缓存失效。
    for (const optional of [
        path.join(ROOT, 'node_modules', 'esbuild', 'package.json'),
        path.join(ROOT, 'node_modules', '.package-lock.json')
    ]) {
        try {
            hash.update(fs.readFileSync(optional));
        } catch {
            // 缺失时对应子构建会自己失败并退回内联打包，这里不额外报错
        }
    }
    // harfbuzz wasm 是唯一被原样复制进产物的宿主资产，必须按内容计入：
    // 它在 node_modules/.package-lock.json 里没有 integrity 字段（dev 依赖），
    // 只靠 package.json 的版本号，同版本重装成不同内容就感知不到了。文件仅 444KB，
    // 直接哈希内容最可靠。
    try {
        hash.update(fs.readFileSync(path.join(ROOT, 'node_modules', 'harfbuzzjs', 'dist', 'harfbuzz.wasm')));
    } catch {
        // 缺失时 office 子构建会自己失败并退回内联打包
    }
    return hash.digest('hex');
}

/** 读取已有缓存签名，命中返回 true */
function readOfficeCacheSignature() {
    try {
        return JSON.parse(fs.readFileSync(OFFICE_CACHE_SIGNATURE, 'utf8')).signature ?? null;
    } catch {
        return null;
    }
}

/**
 * 缓存是否可用。
 *
 * 除了签名与 .complete 标记，还必须逐个确认三个入口文件都在：缓存目录可能被人手动
 * 删过一部分、或磁盘/杀毒软件清理过，而 .complete 标记还留着。此时只查 chunks 目录
 * 是否存在会误判命中，外置后运行时 dynamic import 直接 module not found。
 */
function officeCacheReady(signature) {
    if (signature === null) return false;
    if (readOfficeCacheSignature() !== signature) return false;
    if (!fs.existsSync(OFFICE_CACHE_COMPLETE)) return false;
    const chunksDir = path.join(OFFICE_CACHE_ROOT, 'build', 'chunks');
    return Object.keys(OFFICE_MAIN_ENTRY_NAMES).every((name) => fs.existsSync(path.join(chunksDir, `${name}.js`)));
}

/**
 * 生成构建任务列表。group 为空表示构建该环境的全部 entry。
 * 多进程共享 outDir 时必须由这里先清空，各进程不能再清（配置里 emptyOutDir 已按分组关闭）。
 *
 * 拆分条件同时看核数与内存：renderer 分组后同时有 6 个 rollup 在跑，每个都有独立的
 * AST 与 chunk 缓冲，低内存机器上会直接 OOM，所以内存不足时退回单路 renderer。
 */
function planJobs(cores) {
    const totalGb = os.totalmem() / 1024 ** 3;
    const canSplit = cores >= MIN_CORES_FOR_RENDERER_SPLIT && totalGb >= MIN_MEM_FOR_RENDERER_SPLIT_GB;
    const jobs = [{ target: 'main', group: '' }];
    if (canSplit) {
        for (const group of RENDERER_GROUPS) jobs.push({ target: 'renderer', group });
    } else {
        if (cores >= MIN_CORES_FOR_RENDERER_SPLIT && totalGb < MIN_MEM_FOR_RENDERER_SPLIT_GB) {
            process.stdout.write(
                `[build] 检测到 ${totalGb.toFixed(1)}GB 内存，renderer 不按 entry 拆分（至少需要 ${MIN_MEM_FOR_RENDERER_SPLIT_GB}GB）\n`
            );
        }
        jobs.push({ target: 'renderer', group: '' });
    }
    return jobs;
}

/**
 * 分组并行时多个进程共享同一个 outDir：先在这里统一清空，再把 publicDir 拷一次
 * （各进程的 emptyOutDir / copyPublicDir 已按分组关闭，见 electron.vite.config.ts）。
 */
function prepareOutDirs(jobs) {
    const grouped = new Set(jobs.filter((job) => job.group).map((job) => job.target));
    for (const target of grouped) {
        const outDir = path.join(ROOT, 'dist', target);
        fs.rmSync(outDir, { recursive: true, force: true });
        const publicDir = path.join(ROOT, 'resources', target);
        if (fs.existsSync(publicDir)) {
            fs.cpSync(publicDir, outDir, { recursive: true });
        }
    }
}

/**
 * 启动一次 electron-vite build，target/group 为空表示按原顺序构建全部环境。
 *
 * delayMs 用于错开多个进程加载配置的时刻：electron-vite 把 electron.vite.config.ts
 * 编译成 `electron.vite.config.<Date.now()>.mjs` 再 import，文件名只精确到毫秒，
 * 多个进程同毫秒启动必然撞名，先跑完的那个 finally 里 unlinkSync 会把别人正在
 * import 的文件删掉，报 ENOENT / "config must export or return an object"。
 * 这里按进程序号错开，保证每个进程的配置文件名不同。
 */
function runBuild(target, group, extraEnv = {}, delayMs = 0) {
    return new Promise((resolve) => {
        const env = { ...process.env, ...extraEnv };
        if (target) env.OPENDESK_VITE_TARGET = target;
        if (group) {
            env.OPENDESK_VITE_GROUP = group;
        } else {
            delete env.OPENDESK_VITE_GROUP;
        }
        const launch = () => {
            const child = spawn(
                process.execPath,
                [...resolveHeapArgs(), ELECTRON_VITE_BIN, 'build', '--ignoreConfigWarning', ...extraArgs],
                {
                    cwd: ROOT,
                    stdio: 'inherit',
                    env
                }
            );
            children.add(child);
            if (group && child.pid) {
                // main 是整条链路的瓶颈（单进程 ~30s 且无法再拆），renderer 分组进程让出 CPU：
                // 实测不降优先级时 main 会被 5 个 renderer 进程拖到 60s+。
                try {
                    os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
                } catch {
                    // 部分平台/权限下不支持，忽略即可（只是少一层让路）
                }
            }
            // 不用 reject：一路失败时其他路仍在写 dist，若 Promise.all 立刻抛出会带着
            // 半成品产物退出，所以统一等全部子进程结束再由调用方汇总退出码。
            child.on('error', (error) => {
                children.delete(child);
                console.error(`[build] 子进程启动失败：${error?.message || error}`);
                resolve(1);
            });
            child.on('exit', (code, signal) => {
                children.delete(child);
                resolve(signal ? 1 : (code ?? 1));
            });
        };
        if (delayMs > 0) setTimeout(launch, delayMs);
        else launch();
    });
}

// Web 模式 preload（OPENDESK_WEB_PORT）：同一份 preload 源码换用 WebSocket IPC，见 build-web-preload.mjs
function runWebPreloadBuild() {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'build-web-preload.mjs'), '--production'], {
            cwd: ROOT,
            stdio: 'inherit'
        });
        child.on('error', reject);
        child.on('exit', (code, signal) => resolve(signal ? 1 : (code ?? 1)));
    });
}

/**
 * 确保 office 三个预构建大包有可用缓存，返回缓存目录（供 main 外置使用）。
 * 缓存命中直接返回；未命中就单独构建一次（~26s），之后每轮构建只付内容哈希的 ~250ms。
 * 构建失败或包缺失时返回 null，调用方退回「main 内联打包」的原有行为。
 */
async function prepareOfficePrebuilt(signature, minifyThreads) {
    if (signature === null) return null;
    const buildDir = path.join(OFFICE_CACHE_ROOT, 'build');
    if (officeCacheReady(signature)) {
        process.stdout.write('[build] office 预构建包命中缓存，main 将外置这三个大包\n');
        return buildDir;
    }
    process.stdout.write('[build] 构建 office 预构建包（主板图外置用，命中缓存后跳过）…\n');
    fs.rmSync(OFFICE_CACHE_ROOT, { recursive: true, force: true });
    // 与后面的 renderer 分组错开，避免同毫秒编译配置撞名（见 runBuild 注释）
    const code = await runBuild('office-main', '', {
        OPENDESK_OFFICE_OUT_DIR: buildDir,
        OPENDESK_MINIFY_THREADS: minifyThreads
    });
    if (code !== 0) {
        process.stdout.write('[build] office 预构建包单独构建失败，退回 main 内联打包\n');
        fs.rmSync(OFFICE_CACHE_ROOT, { recursive: true, force: true });
        return null;
    }
    fs.writeFileSync(path.join(buildDir, '.complete'), '');
    fs.writeFileSync(OFFICE_CACHE_SIGNATURE, JSON.stringify({ signature }));
    return buildDir;
}

async function main() {
    const cores = availableCores();
    // 缓存签名要读 89MB，放在并发构建之前算，避免与其他进程抢 IO
    const officeSignature = officeCacheSignature();
    // 先拿锁再动 dist / 缓存目录：两个构建并发会互相 rmSync 掉对方的产物。
    acquireBuildLock();
    if (process.env.OPENDESK_BUILD_SEQUENTIAL === '1' || cores < MIN_CORES_FOR_PARALLEL) {
        if (cores < MIN_CORES_FOR_PARALLEL) {
            process.stdout.write(`[build] 检测到 ${cores} 个 CPU 核心，改为顺序构建\n`);
        }
        const code = await runBuild('', '');
        releaseBuildLock();
        process.exit(code === 0 ? await runWebPreloadBuild() : code);
    }

    const jobs = planJobs(cores);
    prepareOutDirs(jobs);
    // 冷缓存时 office 子构建会和 main + renderer 分组同时跑，它也开 minify 线程池。
    // 并发进程数按「实际会同时运行的进程数」算，否则 office 那一路会按默认值开满线程。
    // 上限取核数：进程数超过核数时无论怎么分线程都会超订，此时多出来的进程只能排队。
    const concurrentProcesses = Math.min(cores, jobs.length + 1);
    const minifyThreads = String(resolveMinifyThreads(cores, concurrentProcesses));
    // office 预构建与 renderer 分组并行跑：冷缓存时它要 ~26s，串行等待等于白等一轮；
    // main 依赖它的产物，所以只有 main 这一个 job 挂在它后面。
    const officePrebuilt = prepareOfficePrebuilt(officeSignature, minifyThreads);
    process.stdout.write(
        `[build] 并行构建 ${jobs.length} 路，每路 minify ${minifyThreads} 线程` +
            `（main+preload 与 renderer 分组；顺序构建：OPENDESK_BUILD_SEQUENTIAL=1）\n`
    );
    const codes = await Promise.all(
        jobs.map(async (job, index) => {
            // 错开 250ms 启动：electron-vite 的临时配置文件名只精确到毫秒，
            // 同毫秒启动的进程会撞名并互相删掉对方的临时文件（见 runBuild 注释）。
            const launchDelay = index * 250;
            if (job.target !== 'main') {
                return runBuild(job.target, job.group, { OPENDESK_MINIFY_THREADS: minifyThreads }, launchDelay);
            }
            const officeDir = await officePrebuilt;
            return runBuild(
                job.target,
                job.group,
                {
                    OPENDESK_MINIFY_THREADS: minifyThreads,
                    ...(officeDir ? { OPENDESK_OFFICE_PREBUILT_DIR: officeDir } : {})
                },
                launchDelay
            );
        })
    );
    releaseBuildLock();
    const failed = jobs.filter((_, index) => codes[index] !== 0);
    if (failed.length > 0) {
        for (const job of failed) {
            console.error(`[build] 构建失败：${job.target}${job.group ? ` (${job.group})` : ''}`);
        }
        process.exit(1);
    }
    process.exit(await runWebPreloadBuild());
}

main().catch((error) => {
    console.error(`[build] ${error?.message || error}`);
    killChildren(1);
});
