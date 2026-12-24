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
 * hdcthis 运行时策略（仅 OpenHarmony PC，standard 模式）。
 *
 * OpenDesk 不再为子进程强制注入托管 HDCTHIS_HOME 后，hdcthis 回落到自身默认布局：
 *   - ~/.hdcthis：运行目录（key.pwd、hdckey、pid、日志，以及 .harmony/.hdc 子目录）。
 *     每次调用都要读写 key.pwd/hdckey、创建 .harmony 软链并追加 server.log。
 *   - ~/.hdcthis-cache：~/.local/bin/hdcthis 包装脚本默认设置的 HDCTHIS_HDC_DIR，
 *     存放改写路径并重签后的 hdc 二进制（先写临时文件再 rename）。
 *   - ~/.harmony：hdc 原生信任材料目录。prepare_base_home 读取真实 ~/.harmony 目录项，
 *     并将非 hdcthis 密钥条目软链进 ~/.hdcthis/.harmony 供子进程 hdc 读取。
 *
 * 以上目录在 standard 沙箱策略中均不在默认放行清单（仅 interpreters/、临时目录、
 * ~/.cache/opendesk-sandbox 等放行），若不放行会命中 /** 兜底读写 ask，且 dynabox
 * cache_ttl/grant_ttl 为 0，hdcthis 每次运行都会对同一批文件反复弹窗甚至卡满超时。
 *
 * 读写放行属显式取舍（同 agents.ts 的运行时目录读写放行）：运行目录与包装脚本产物目录
 * 由 hdcthis 自身管理，不放行写则 hdcthis 无法工作；.harmony 内 hdckey/hdckey.pub 为
 * 加密私钥与公钥（hdcthis 每次运行必读本目录条目与经软链解析后的目标），不放行读则
 * prepare_base_home 与握手链路仍会触发读 ask。用户显式配置的 deny/ask 规则优先级高于
 * 本 allow，不受此处影响。
 *
 * 仅注入 standard 模式（createAppPolicyRules 只被 createDefaultPermissionRules 引用），
 * 且仅限 OpenHarmony 平台；非鸿蒙平台返回空数组。路径按 {home}（os.homedir()）展开，
 * 与 hdcthis 的 HOME 解析（process.env.HOME → 家目录）一致。
 */

import type { PermissionRule } from '../permission.js';
import { homeRules } from './common.js';

const HDCTHIS_RUNTIME_PATTERNS = [
    '{home}/.hdcthis',
    '{home}/.hdcthis/**',
    '{home}/.hdcthis-cache',
    '{home}/.hdcthis-cache/**',
    '{home}/.harmony',
    '{home}/.harmony/**'
];

export function createHdcthisPolicyRules(homeDir?: string): PermissionRule[] {
    if ((process.platform as string) !== 'openharmony') return [];
    return homeRules(HDCTHIS_RUNTIME_PATTERNS, 'read', 'allow', homeDir).concat(
        homeRules(HDCTHIS_RUNTIME_PATTERNS, 'write', 'allow', homeDir)
    );
}
