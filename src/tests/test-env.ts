import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureTestTempDirectory } from './test-temp-dir.js';

const TEMP_DIRECTORY_PREFIX = 'opendesk-test-data-';
// 单次测试运行（含全量并发）远短于该阈值，命中的条目必然是历史残留
const STALE_TEMP_DIRECTORY_MS = 2 * 60 * 60 * 1000;

// OpenHarmony 上 TMPDIR 缺省即 HOME，os.tmpdir() 会退化到家目录本身，测试产物
// 会直接堆在家目录根下。这里改用家目录内的测试专用目录，并钉住 TMPDIR，让被测代码
// 与派生子进程的 os.tmpdir() 也指向这里。目录不整体清空（并行测试进程共享它，
// 谁清空谁就会删掉别人正在用的临时目录），残留按 mtime 阈值回收。
const testTempDirectoryRoot = ensureTestTempDirectory();
if (testTempDirectoryRoot !== os.tmpdir()) {
    process.env.TMPDIR = testTempDirectoryRoot;
}

// node:test / jest 的 worker 进程可能被宿主强杀，依赖 process exit 事件清理会泄漏，
// 因此在每次测试进程启动时顺带回收超过阈值的残留（自身的隔离目录由 exit 兜底清理）。
// 回收范围是根目录下的所有条目：各测试自己 mkdtemp 出来的名字五花八门，只认
// opendesk-test-data- 前缀会让它们永久堆积。
function removeStaleEntries(): void {
    let entries: string[];
    try {
        entries = fs.readdirSync(testTempDirectoryRoot);
    } catch {
        return;
    }
    for (const entry of entries) {
        const target = path.join(testTempDirectoryRoot, entry);
        try {
            if (Date.now() - fs.statSync(target).mtimeMs > STALE_TEMP_DIRECTORY_MS) {
                fs.rmSync(target, { recursive: true, force: true });
            }
        } catch {
            // 并发的其他测试进程可能正在使用或删除它，忽略即可
        }
    }
}

// 附加插件目录会合并进内置级插件目录：留着开发 shell 里的环境变量，所有插件发现类用例
// 都会多出真实目录里的插件，断言随环境变化。用例需要时自行调用 setRuntimePluginsDirectories。
delete process.env.OPENDESK_PLUGINS_DIRECTORY;

// 宿主（OpenDesk 内置 shell / dev runtime）注入的本地运行时能力快照会让
// createHarmonyLocalRuntimeState 直接复用快照、跳过命令探测，探测类用例随之失真
delete process.env.OPENDESK_HARMONY_LOCAL_RUNTIME_STATE;

// 测试进程若不隔离，Setting 会把数据目录解析到真实用户目录（如 %APPDATA%/opendesk），
// 任何触达任务/设置/日志的测试都会在其中留下 task_list.json、task_*.json 等残留，
// GUI 启动后这些残留会以“未命名任务”的形式出现在任务列表里。
// Jest 通过 setupFiles 加载本模块，node:test 通过 `node --import tsx --test --import` 加载。
//
// 这里**无条件**建立隔离：宿主环境（OpenDesk 内置 shell、CI 注入等）可能已经带了
// OPENDESK_CONFIG_DIRECTORY / OPENDESK_HARMONY_* 变量，若因此跳过隔离，测试就会写到
// 真实目录——在鸿蒙 /storage（HMDFS）上连 chmod 0600 都被默认 ACL 强制成 0660，
// 权限类断言必然失败。用例需要别的目录时请用 setCustomOpendeskDirectory（优先级更高）。
removeStaleEntries();
const isolatedDirectory = fs.mkdtempSync(path.join(testTempDirectoryRoot, TEMP_DIRECTORY_PREFIX));
process.env.OPENDESK_CONFIG_DIRECTORY = isolatedDirectory;
// 兼容曾短暂发布过的拼写
process.env.OPENDDESK_CONFIG_DIRECTORY = isolatedDirectory;

// 鸿蒙平台上 getHarmonyRuntimeEnvironment() 解析出的 appDataDir/tempDir/cacheDir
// 优先级高于 OPENDESK_CONFIG_DIRECTORY，必须一并重定向，否则 Setting / 任务临时文件
// 会写进运行中应用的沙箱目录（属主是应用 uid，测试进程无权 rename 覆盖 setting.json）。
// userHomeDir 也要一起改：初始化时会把它序列化成 HOME，留着真实家目录等于把 `~`
// 展开与 getHomePath() 都指回用户家目录，隔离就被绕过了。
if (process.env.OPENDESK_HARMONY_APP_DATA_DIR !== undefined) {
    process.env.OPENDESK_HARMONY_APP_DATA_DIR = isolatedDirectory;
    // tempDir 会被序列化成 TMPDIR：指向测试临时根，而不是 isolated 内部的子目录。
    // 若指到 isolated/tmp，os.tmpdir() 就成了数据目录的子目录，"应用数据落在
    // os.tmpdir() 之下"的既有断言（ut/node/utils/test-env-isolation）会失效。
    process.env.OPENDESK_HARMONY_TEMP_DIR = testTempDirectoryRoot;
    process.env.OPENDESK_HARMONY_CACHE_DIR = path.join(isolatedDirectory, 'cache');
    if (process.env.OPENDESK_HARMONY_USER_HOME_DIR !== undefined) {
        const isolatedHomeDirectory = path.join(isolatedDirectory, 'home');
        fs.mkdirSync(isolatedHomeDirectory, { recursive: true });
        process.env.OPENDESK_HARMONY_USER_HOME_DIR = isolatedHomeDirectory;
    }
}

process.on('exit', () => {
    try {
        fs.rmSync(isolatedDirectory, { recursive: true, force: true });
    } catch {
        // 临时目录清理失败不影响测试进程退出，残留由下次启动时的回收逻辑兜底
    }
});
