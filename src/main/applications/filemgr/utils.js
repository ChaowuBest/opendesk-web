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

// FileMgr source identifiers remain untouched; only filesystem/path boundaries use this view.
export function resolveDriveRootPath(value, platform) {
    if (platform === 'win32' && typeof value === 'string' && /^[A-Za-z]:[/\\]?$/.test(value)) {
        return `${value.slice(0, 2)}/`;
    }
    return value;
}

/**
 * 主动让出一轮宏任务。
 *
 * FileMgr 的索引写入依赖 better-sqlite3 同步引擎，await 只是回到同一段微任务队列，
 * 不会把线程还给消息循环；只有 setImmediate 这样的宏任务边界才会让父端口上排队的
 * 请求有机会执行。扫描、索引删除、全文索引的批次之间调用本函数，避免一次全量操作
 * 独占 worker 线程几十秒、把其他应用（如 agentoffice 的 staff 列表）一起挂住。
 */
export function yieldToEventLoop() {
    return new Promise((resolve) => setImmediate(resolve));
}

// Only an occupied deletion target can be deferred while the healthy stores stay online.
export function indexDeletionWaitAlert(error, failure) {
    if (failure?.operation !== 'delete' || failure.cleanupFailures.length) return null;
    if (error.code === 'EBUSY' && error.path?.endsWith('.wasm.db.lock'))
        return { code: 'index_recovery_lock', data: { path: error.path } };
    if (error.code === 'EBUSY' || (process.platform === 'win32' && error.code === 'EPERM'))
        return { code: 'index_recovery_wait' };
    return null;
}
