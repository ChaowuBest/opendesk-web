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
 * 社区灵感案例清单相关的纯函数（与 pluginmgr / benchmark 的 catalog-common.ts 同构）。
 *
 * 单独成文件是为了让渲染层可以安全地在运行时引用：这里只有纯数据判定，不依赖
 * node 内置模块，不会把主进程模块拖进渲染层打包。社区卡片上的「下载 / 已安装 /
 * 可更新」与主进程下载前的版本闸门共用同一套判定，避免界面显示能装、装下去却被拒。
 */

/**
 * 社区清单条目相对本地已安装案例的状态。
 *
 * - `not-installed`：本地没装，显示下载
 * - `installed`：已安装且清单不比本地新（含本地版本读不出来的情况）
 * - `update-available`：清单版本高于本地版本，显示更新
 */
export type InspirationInstallState = 'not-installed' | 'installed' | 'update-available';

/**
 * 清单条目相对本地已安装案例的状态。
 *
 * @param installed 本地是否已安装（按案例 id 判断）
 * @param installedVersion 本地已安装版本；目录在但 manifest 损坏时为 undefined
 * @param catalogVersion 清单条目声明的版本（schema 保证为正整数）
 */
export function resolveInspirationInstallState(
    installed: boolean,
    installedVersion: number | undefined,
    catalogVersion: number
): InspirationInstallState {
    if (!installed) return 'not-installed';
    // 灵感版本号是 schema 约束的正整数（不同于插件的 SemVer），直接比较即可；
    // 本地版本读不出来时无从比较，按已安装处理（与插件市场同口径：不打扰用户）
    return installedVersion !== undefined && installedVersion < catalogVersion ? 'update-available' : 'installed';
}

/** 下载被版本闸门拒绝的原因：`alreadyInstalled` 同版重装；`versionNotNewer` 清单不比本地新（降级） */
export type InspirationDownloadBlockReason = 'alreadyInstalled' | 'versionNotNewer';

/**
 * 下载前的版本闸门：只有「本地没装」或「清单比本地新」才放行。
 *
 * 与渲染层三态判定共用同一套口径（见 resolveInspirationInstallState）：
 * 同版重装没有意义；清单更旧（例如另一渠道还挂着同 id 的旧条目）更不能把本地
 * 新版覆盖回去，那等于让旧渠道把案例版本和归属一起劫走。本地目录在但 manifest
 * 损坏（读不出版本）时放行——此时下载是修复路径，替换整目录后案例恢复可用。
 *
 * @returns 拒绝原因；放行时返回 undefined
 */
export function resolveInspirationDownloadBlock(
    installed: boolean,
    installedVersion: number | undefined,
    catalogVersion: number
): InspirationDownloadBlockReason | undefined {
    if (!installed || installedVersion === undefined) return undefined;
    if (catalogVersion === installedVersion) return 'alreadyInstalled';
    if (catalogVersion < installedVersion) return 'versionNotNewer';
    return undefined;
}
