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
 * 测试启动包装器：用法 `node --import tsx scripts/run-tests.ts <command> [args...]`。
 *
 * 两项职责：
 *
 * 1. 注入 TMPDIR 为测试专用临时目录（见 src/tests/test-temp-dir.ts）。OpenHarmony 上
 *    TMPDIR 缺省即家目录，os.tmpdir() 会退化到 `~`，不加这层的话测试产物会直接堆在
 *    家目录根下。目录只做幂等的"确保可用"，不整体清空——多个测试进程可能并发共享它。
 *
 * 2. 统一 node:test 的并发上限：鸿蒙 PC 大小核混布，跑满全部核会把测试和整机交互一起
 *    拖慢。口径与 jest.config.ts 的 maxWorkers 一致；命令行显式传了就不再覆盖。
 *
 * 注意不要写成 `tsx scripts/run-tests.ts ...`：tsx 4.x 的 CLI 会在 TMPDIR 下 createServer
 * 起一个 unix domain socket 作 IPC，而 OpenHarmony 的 HMDFS 家目录（以及沙箱内的 /tmp）
 * 不允许 bind unix socket，直接 `listen EPERM` 崩在测试启动之前。`--import tsx` 只挂载
 * 它需要的类型剥离 loader，不建 IPC server，跨平台同样可用。
 */

import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { ensureTestTempDirectory } from '../src/tests/test-temp-dir.js';

const TEST_CONCURRENCY_LIMIT = 6;

const [command, ...args] = process.argv.slice(2);

if (!command) {
    console.error('用法: node --import tsx scripts/run-tests.ts <command> [args...]');
    process.exit(2);
}

const testIndex = args.indexOf('--test');
if (testIndex !== -1 && !args.some((arg) => arg.startsWith('--test-concurrency'))) {
    // Node 将首个测试路径之后的参数也当作路径，选项必须放在路径之前。
    const concurrency = Math.min(TEST_CONCURRENCY_LIMIT, Math.max(1, availableParallelism() - 1));
    args.splice(testIndex + 1, 0, `--test-concurrency=${concurrency}`);
}

const child = spawn(command, args, {
    stdio: 'inherit',
    env: { ...process.env, TMPDIR: ensureTestTempDirectory() }
});

child.on('error', (error) => {
    console.error(`无法启动测试命令 ${command}: ${error.message}`);
    process.exit(1);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    // 转发一次即可：子进程退出后由下面的 exit 分支重放同一信号结束自己，
    // once 已消费掉 handler，重放时走默认终止，不会形成循环
    process.once(signal, () => child.kill(signal));
}

child.on('exit', (code, signal) => {
    if (signal) {
        // 与子进程保持一致的终止方式，避免上层脚本误判为正常退出
        try {
            process.kill(process.pid, signal);
        } catch {
            process.exit(1);
        }
        return;
    }
    process.exit(code ?? 1);
});
