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

import { spawn, type ChildProcess } from 'child_process';

/**
 * 终止子进程及其派生的整棵进程树。
 *
 * `child.kill()` 只对直接子进程生效：经 shell 执行的脚本被杀的只是 sh / cmd.exe
 * 这层外壳，脚本里用 `&` 拉起的后台进程会成为孤儿继续运行。Windows 上用
 * `taskkill /T /F` 枚举子树；POSIX 上要求 spawn 时 `detached: true` 让子进程
 * 成为进程组组长，再对整个进程组发 SIGKILL。
 *
 * Windows 上 `taskkill` 杀完后 close 事件不一定触发（stdio 管道句柄未随进程退出
 * 释放），调用方不要等 close 才收尾；主动 destroy stdout/stderr 可避免管道句柄
 * 拖住事件循环（jest --detectOpenHandles 会报 PIPEWRAP）。
 */
export function killTree(child: ChildProcess | null): void {
    if (!child || child.pid === undefined) {
        return;
    }
    try {
        if (process.platform === 'win32') {
            spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']);
        } else {
            process.kill(-child.pid, 'SIGKILL');
        }
    } catch {
        try {
            child.kill('SIGKILL');
        } catch {
            /* 进程已退出 */
        }
    }
}
