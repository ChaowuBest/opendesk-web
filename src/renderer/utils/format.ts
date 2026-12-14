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

/** part 占 total 的百分比（一位小数），非法或非正输入返回 '0%' */
export function formatPercent(part: number, total: number): string {
    if (!Number.isFinite(part) || !Number.isFinite(total) || part <= 0 || total <= 0) {
        return '0%';
    }
    return `${((part / total) * 100).toFixed(1)}%`;
}

/**
 * 家目录（preload 注入的 `systemInfo.homePath`）；不可用时返回空串。
 * 调用方显式取一次再传给 formatHomePath，让格式化函数本身保持纯函数、不依赖全局。
 *
 * 注意与文件管理器渲染进程里的同名函数（`main/applications/filemgr/renderer/state.js`）区分：
 * 那个读的是 filemgr 自己的平台快照，这里是主窗口 preload 注入的系统信息，两者语境不同、值应当一致。
 */
export function getSystemHomePath(): string {
    if (typeof window === 'undefined') return '';
    const home = window.systemInfo?.homePath;
    return typeof home === 'string' ? home : '';
}

/**
 * 归一化成可比较的形式，仅用于前缀比较：
 * 反斜杠换正斜杠是等长的逐字符替换，尾部裁剪只缩短结尾，因此「在归一化串上算出的起始下标」
 * 对原始串同样成立——调用方据此回原始串取剩余部分，保住原始分隔符。
 */
function toComparable(path: string): string {
    return path.replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * 把家目录前缀换成 `~`：命中返回 `~/...`（正好是家目录时返回 `~`），未命中返回 null。
 * 只替换前缀，剩余部分沿用原始路径的分隔符——Windows 上显示成 `~\Projects`，
 * 不会把一个反斜杠风格的路径改成正斜杠风格。
 */
function shortenLeadingHome(target: string, home: string): string | null {
    const comparableHome = toComparable(home);
    // 家目录退化成空串或裸盘符（'/'、'C:'）时不简化，否则会把整条路径吃掉
    if (!comparableHome.includes('/')) return null;
    const comparableTarget = toComparable(target);
    // Windows 盘符路径大小写不敏感；其余平台保持原样比较
    const caseInsensitive = /^[a-zA-Z]:\//.test(comparableHome);
    const head = comparableTarget.slice(0, comparableHome.length);
    const headMatches = caseInsensitive ? head.toLowerCase() === comparableHome.toLowerCase() : head === comparableHome;
    if (!headMatches) return null;
    // 必须落在目录边界上：/home/user2 不能被 /home/user 简化
    const rest = comparableTarget.slice(comparableHome.length);
    if (rest !== '' && !rest.startsWith('/')) return null;
    // 边界校验完再回原始路径取剩余部分，保住原始分隔符（比较用的两处只做了等长替换与尾部裁剪）
    return `~${target.slice(comparableHome.length, comparableHome.length + rest.length)}`;
}

/**
 * 路径的展示简化：位于家目录之下时显示成 `~/...`。
 * 只影响界面文本，持久化的路径数据保持不变；家目录未知时原样返回。
 *
 * `homePath` 必填（调用方传 `getSystemHomePath()`）：这里不做隐式全局读取，
 * 否则任何用到本函数的测试都得先摆好 `window.systemInfo`，且用例间顺序敏感。
 */
export function formatHomePath(target: string, homePath: string): string {
    if (!target || !homePath) return target;
    return shortenLeadingHome(target, homePath) ?? target;
}
