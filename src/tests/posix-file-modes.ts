/**
 * 判断当前临时目录所在的文件系统是否真的支持 POSIX 权限位。
 *
 * 两类环境不支持，chmod 0600 之后 stat 返回的不是 0600：
 * - Windows：libuv 只把 chmod 映射成只读属性（0o444 / 0o666）。
 * - OpenHarmony HMDFS：新文件权限被默认 ACL 强制成 0660，chmod 0600 无效。
 *
 * 这些平台上"写入后 mode === 0o600"的断言只能反映文件系统的上限，无法验证被测
 * 代码是否真的设置了权限位，因此相关断言应跳过而不是放宽成"随便什么值都行"。
 * 探测在 os.tmpdir() 进行：测试的数据目录、临时文件都落在同一文件系统下。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

const PROBE_MODE = 0o600;

let cachedResult: boolean | undefined;

export function supportsPosixFileModes(): boolean {
    if (process.platform === 'win32') {
        return false;
    }
    if (cachedResult !== undefined) {
        return cachedResult;
    }
    cachedResult = probe();
    return cachedResult;
}

function probe(): boolean {
    let probeDirectory: string;
    try {
        probeDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'opendesk-posix-mode-probe-'));
    } catch {
        return false;
    }
    const probeFile = path.join(probeDirectory, 'probe');
    try {
        fs.writeFileSync(probeFile, '');
        fs.chmodSync(probeFile, PROBE_MODE);
        return (fs.statSync(probeFile).mode & 0o777) === PROBE_MODE;
    } catch {
        return false;
    } finally {
        fs.rmSync(probeDirectory, { recursive: true, force: true });
    }
}
