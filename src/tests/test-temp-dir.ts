import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 家目录下用于承载全部测试临时产物的目录名 */
const TEST_TEMP_DIRECTORY_NAME = '.opendesk-test-tmp';

/**
 * OpenHarmony 上 TMPDIR 缺省即 HOME，os.tmpdir() 会退化到家目录本身（见
 * src/main/utils/temp.ts 中的同类判断），于是测试里所有 mkdtemp 都会在家目录根下
 * 留下 opendesk-xxx 目录，越积越多。这类平台改用家目录内的固定子目录。
 */
function usesDedicatedTestTempDirectory(): boolean {
    if (process.platform !== 'openharmony') {
        return false;
    }
    const homeDirectory = os.homedir();
    // 家目录解析失败（空串或根目录）时退回 os.tmpdir()
    return Boolean(homeDirectory) && path.dirname(homeDirectory) !== homeDirectory;
}

function isSameOrInside(candidate: string, parent: string): boolean {
    const normalizedCandidate = candidate.replace(/\/+$/, '');
    const normalizedParent = parent.replace(/\/+$/, '');
    return normalizedCandidate === normalizedParent || normalizedCandidate.startsWith(`${normalizedParent}/`);
}

/**
 * 解析测试临时目录根。鸿蒙上为 `~/.opendesk-test-tmp`，其余平台为 os.tmpdir()。
 */
function resolveTestTempDirectoryRoot(): string {
    return usesDedicatedTestTempDirectory() ? path.join(os.homedir(), TEST_TEMP_DIRECTORY_NAME) : os.tmpdir();
}

/**
 * 在临时目录根缺失（或符号链接悬空）时重建它：家目录所在的 HMDFS 不支持 unix
 * domain socket（listen 直接 EPERM），而 TMPDIR 下建 socket 是 tsx、vite 等工具的
 * 常规行为，所以把 `~/.opendesk-test-tmp` 做成指向系统临时目录的符号链接：路径语义
 * 不变，实际文件落在支持 socket 的文件系统上。os.tmpdir() 也退化到家目录时没有别处
 * 可去，只能用真实目录。
 *
 * 不清理已有内容：并行运行的测试进程（IDE 内置 runner 与 `npm test` 并存、CI 并行
 * job）共享同一个根，谁清空谁就会删掉别人正在用的临时目录。残留由 test-env.ts 里
 * 按 mtime 阈值的回收逻辑与各测试进程自己的 exit 清理兜底。
 */
function createDedicatedTestTempDirectory(root: string): string {
    // 只可能是悬空链接或非目录：rmSync 对符号链接只删链接本身，不会动目标内容
    fs.rmSync(root, { recursive: true, force: true });

    const systemTempDirectory = os.tmpdir();
    if (!isSameOrInside(systemTempDirectory, os.homedir())) {
        const realDirectory = path.join(systemTempDirectory, TEST_TEMP_DIRECTORY_NAME);
        fs.mkdirSync(realDirectory, { recursive: true });
        try {
            fs.symlinkSync(realDirectory, root);
            return root;
        } catch {
            // 文件系统不支持符号链接时退回真实目录
        }
    }

    fs.mkdirSync(root, { recursive: true });
    return root;
}

/**
 * 确保测试临时目录根可用，幂等。
 *
 * 供测试启动入口（scripts/run-tests.ts）与每个测试进程（jest setupFiles /
 * node:test --import）共同调用，因此必须并发安全：只在根不存在或悬空时重建，
 * 绝不删除已有内容。
 */
export function ensureTestTempDirectory(): string {
    const root = resolveTestTempDirectoryRoot();
    if (!usesDedicatedTestTempDirectory()) {
        return root;
    }
    try {
        if (fs.statSync(root).isDirectory()) {
            return root;
        }
    } catch {
        // 不存在或悬空符号链接，走下面的重建
    }
    return createDedicatedTestTempDirectory(root);
}
