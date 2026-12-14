/**
 * Copyright (c) 2026 The OpenDesk Team
 * OpenDesk is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of the Mulan PSL v2 at: http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */

import path from 'node:path';
import picomatch from 'picomatch';

import type { PermissionRule } from '../../../aikernel/security/permission.js';

export function expandPermissionPattern(pattern: string): string[] {
    const normalized = pattern.replace(/\\/g, '/').replace(/\/+/g, '/');
    if (normalized.endsWith('{,/**}')) {
        const base = normalized.slice(0, -'{,/**}'.length).replace(/\/$/, '');
        return [base || '/', `${base || ''}/**`];
    }
    return [normalized];
}

/**
 * 策略文本后处理：`perm = "allow"` 的 `X/**` 自动附带一条同 access 的 `X`。
 *
 * 为什么需要：四平台 native 侧的路径 glob 语义一致——**尾部 `**` 只覆盖子树，
 * 不匹配目录自身**（`/x/**` 命中 `/x/a`，不命中 `/x`；`/**` 同理不命中根 `/`）。
 * 所以只写 `X/** allow` 时，`X` 自身仍会落到更宽的兜底规则上：readonly 模式下
 * `/C/Windows/** read allow` 若不附带 `/C/Windows`，全盘 `/** read deny` 会让
 * `dir C:\Windows`、PATH 目录的逐目录 stat、工具链安装根的探测全部失败。
 *
 * 为什么只补 allow：deny 的 `X/**` 语义就是"只拒内部、目录本身放行"
 * （SENSITIVE_HOME_DIRS 这类敏感目录读 deny 依赖它——目录仍可列，内容读被拒），
 * 补 `X` 会把目录本身也拒掉，与预期特性相反。
 *
 * 去重键取 (access, path) 而非 (access, path, perm)：如果策略里已有 `X` 的
 * deny/ask，补一条 `X` allow 只会输给同 spec 的它（同 spec 取更严者），结果不变，
 * 不如不补。
 *
 * 追加位置在文本末尾（`[[rules]]` 之后，`[ask]` 段与所有规则同在它之前），
 * most-specific 语义下顺序无关，且不重排既有行——既有精确断言的测试仍成立。
 */
function expandAllowTreeRules(text: string): string {
    const seen = new Set<string>();
    const trees: { base: string; access: string }[] = [];
    let current: { path?: string; access?: string; perm?: string } | null = null;
    const flush = (): void => {
        if (current && current.path !== undefined && current.access !== undefined) {
            seen.add(`${current.access}\u0000${current.path}`);
            if (current.perm === 'allow' && current.path.endsWith('/**')) {
                trees.push({ base: current.path.slice(0, -3) || '/', access: current.access });
            }
        }
        current = null;
    };
    for (const line of text.split('\n')) {
        if (line.trim() === '[[rules]]') {
            flush();
            current = {};
            continue;
        }
        if (!current) continue;
        const match = /^\s*(path|access|perm)\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(line);
        if (!match) continue;
        // 值由 JSON.stringify 生成，这里反解转义后按原文处理
        try {
            current[match[1] as 'path' | 'access' | 'perm'] = JSON.parse(`"${match[2]}"`) as string;
        } catch {
            /* 非法转义：跳过该字段，宁缺勿错 */
        }
    }
    flush();

    const additions: string[] = [];
    for (const { base, access } of trees) {
        const key = `${access}\u0000${base}`;
        if (seen.has(key)) continue;
        seen.add(key);
        additions.push(`[[rules]]\npath = ${JSON.stringify(base)}\naccess = ${JSON.stringify(access)}\nperm = "allow"`);
    }
    if (additions.length === 0) return text;
    return `${text.replace(/\n+$/, '')}\n\n${additions.join('\n\n')}\n`;
}

/** Windows：宿主盘符路径 → 沙箱根相对路径（/C/foo ↔ C:\foo）；非盘符路径返回 null。 */
export function hostPatternToVirtual(pattern: string): string | null {
    const normalized = pattern.replace(/\\/g, '/');
    const drive = /^([A-Za-z]):(?:\/(.*))?$/.exec(normalized);
    if (drive) return `/${drive[1].toUpperCase()}${drive[2] ? `/${drive[2]}` : ''}`;
    return null;
}

/**
 * Linux 透明路径：沙箱内路径即宿主路径（恒等）。返回 null 表示无法映射
 * （非绝对路径且非 `**`）：跳过该规则，避免导出非法 path 导致策略加载失败。
 */
export function hostPatternToVirtualLinux(pattern: string): string | null {
    if (pattern === '**') return '/**';
    const normalized = pattern.replace(/\\/g, '/');
    return normalized.startsWith('/') ? normalized : null;
}

/** 调试实例数据目录后缀（setting.ts resolveWritableUserDataRoot 的 -debug 布局） */
const DEBUG_DATA_DIR_SUFFIX = '-debug';
/**
 * OpenDesk 数据目录（主实例与调试实例共用）中保持 read ask 的凭据 pattern：
 * setting.json 含模型 API Key，.enc 后缀是各应用经 safeStorage 加密的凭据落盘文件
 * （apps/adminconsole 下的 admin-token.enc、顶层的 browser-credentials.enc 等）——
 * 对齐 policies/common.ts"凭据宁 ask 不 allow"原则。
 *
 * .enc 用通配而非文件名清单：新增应用凭据不会静默落进调试实例的整树 read allow。
 * 单段通配与跨段通配双写，是因为沙箱原生层与 picomatch 对 `**` 是否匹配零段目录
 * 语义不一致，双写消除歧义（picomatch 侧冗余无害）。
 */
const CREDENTIAL_PATTERNS = ['setting.json', '*.enc', '**/*.enc'];
/** 主实例保持子目录粒度写放行的框架数据（setting.json 等敏感文件不暴露写） */
const MAIN_INSTANCE_WRITE_SUBDIRS = ['logs', 'artifacts', 'tasks'];

/**
 * OpenDesk 框架数据目录（主实例 + 调试实例 <dir>-debug）的沙箱规则单一来源，
 * 供 Windows policyText 与 Linux/OpenHarmony policyLinuxTail 共用。复用权限
 * 引擎的 PermissionRule 形态（resourceType 固定 'file'，pathPattern 为宿主
 * 路径 glob），两平台差异仅剩路径映射（调用方注入）与主实例写放行粒度
 * （历史行为：Windows 子目录、Linux 整树）。
 *
 * 返回顺序即生效顺序（Windows 顺序首个命中、Linux/OH 同构），更具体的规则
 * 必须先于整树通配：
 * - 主实例 trash 写 deny（回收站是误删数据恢复区；--del-to-trash 的写入由
 *   原生层 internal 豁免，不经策略判定，不受此 deny 影响）；
 * - 主实例与调试实例：凭据（setting.json / *.enc）read ask 先于其余放行规则；
 * - 调试实例（<dir>-debug）：trash 写 deny（回收站保护）→ 凭据 read ask
 *   → 整树读写 allow（Electron Cache/Local Storage 等启动必需 IO；沙箱内
 *   npm run start 拉起调试实例时漏放会逐次弹窗卡死无人值守场景）；
 * - 主实例：写放行（readonly 语义由调用方整体跳过本清单承载）。
 *
 * dir 本身已是调试数据目录（调试实例内生成策略）时跳过调试实例规则——
 * <dir>-debug-debug 不存在，避免导出无意义规则。
 */
export function opendeskDataDirRules(
    dir: string,
    options: { mainWriteGranularity: 'subdirs' | 'tree' }
): PermissionRule[] {
    const root = dir.replace(/\\/g, '/').replace(/\/+$/, '');
    const rules: PermissionRule[] = [
        { resourceType: 'file', action: 'write', pathPattern: `${root}/trash/**`, effect: 'deny' }
    ];
    // 主实例 read 本由"工作区外 read ask"兜底，这里显式 ask 是防御性的：一旦日后
    // 主实例 read 像调试实例那样整树放宽，凭据不会被顺带放通。
    for (const pattern of CREDENTIAL_PATTERNS) {
        rules.push({ resourceType: 'file', action: 'read', pathPattern: `${root}/${pattern}`, effect: 'ask' });
    }
    if (!root.endsWith(DEBUG_DATA_DIR_SUFFIX)) {
        const debugRoot = `${root}${DEBUG_DATA_DIR_SUFFIX}`;
        rules.push({ resourceType: 'file', action: 'write', pathPattern: `${debugRoot}/trash/**`, effect: 'deny' });
        for (const pattern of CREDENTIAL_PATTERNS) {
            rules.push({ resourceType: 'file', action: 'read', pathPattern: `${debugRoot}/${pattern}`, effect: 'ask' });
        }
        rules.push({ resourceType: 'file', action: 'write', pathPattern: `${debugRoot}/**`, effect: 'allow' });
        rules.push({ resourceType: 'file', action: 'read', pathPattern: `${debugRoot}/**`, effect: 'allow' });
    }
    const mainWritePaths =
        options.mainWriteGranularity === 'subdirs'
            ? MAIN_INSTANCE_WRITE_SUBDIRS.map((sub) => `${root}/${sub}/**`)
            : [`${root}/**`];
    for (const pathPattern of mainWritePaths) {
        rules.push({ resourceType: 'file', action: 'write', pathPattern, effect: 'allow' });
    }
    return rules;
}

/** 结构化框架数据目录规则 → TOML 规则行；映射失败（非盘符路径等）的规则跳过 */
function serializeOpendeskDataDirRules(
    rules: PermissionRule[],
    mapPath: (hostPath: string) => string | null,
    quote: (value: string) => string
): string[] {
    return rules
        .map((rule) => ({ ...rule, pathPattern: mapPath(rule.pathPattern) }))
        .filter((rule): rule is PermissionRule & { pathPattern: string } => rule.pathPattern !== null)
        .map(
            (rule) =>
                `[[rules]]\npath = ${quote(rule.pathPattern)}\naccess = ${quote(rule.action)}\nperm = ${quote(rule.effect)}`
        );
}

function orderedRules(rules: PermissionRule[] | undefined): PermissionRule[] {
    // 权限引擎（GlobPermissionEnforcer）按 deny > ask > allow 求值、与插入顺序无关；
    // 这里同序导出只是让策略文本可读（most-specific 下判定与顺序无关，同 spec
    // 平局由 native 侧取更严者，不取先出现者）。
    const rank = { deny: 0, ask: 1, allow: 2 } as const;
    return [...(rules || [])].sort((left, right) => rank[left.effect] - rank[right.effect]);
}

function rulesToLines(rules: PermissionRule[] | undefined, toVirtual: (expanded: string) => string | null): string[] {
    const lines: string[] = [];
    // 同一 (path, access, perm) 的规则块只导出一次：规则集来自权限引擎快照 +
    // 各生成器内建清单，重复块（PATH 展开撞系统前缀等）只会白白放大序列化体积，
    // 推高 dynobox 64KB 环境变量上限的触发概率。
    // 注意这里**不做** allow 的 `X/**` → `X` 补全：那是策略文本组装（policyText*）
    // 的职责（expandAllowTreeRules），本函数只负责"引擎规则 → TOML 行"的映射，
    // 单独导出（permissionRulesForSandbox）时应保持与引擎规则一一对应。
    const seen = new Set<string>();
    const push = (line: string) => {
        if (seen.has(line)) return;
        seen.add(line);
        lines.push(line);
    };
    for (const rule of orderedRules(rules)) {
        if (rule.resourceType !== 'file' && rule.resourceType !== '*') continue;
        const access = rule.action === '*' ? 'all' : rule.action;
        if (!['read', 'write', 'execute', 'all'].includes(access)) continue;
        if (access === 'execute') continue;
        const exportedAccesses = access === 'all' ? ['read', 'write'] : [access];
        for (const expanded of expandPermissionPattern(rule.pathPattern)) {
            const virtual = toVirtual(expanded);
            if (!virtual) continue;
            for (const exportedAccess of exportedAccesses) {
                push(
                    `[[rules]]\npath = ${JSON.stringify(virtual)}\naccess = ${JSON.stringify(exportedAccess)}\nperm = ${JSON.stringify(rule.effect)}`
                );
            }
        }
    }
    return lines;
}

/** Windows 版策略文本（/C/... 前缀语义）。 */
export function permissionRulesForSandbox(rules: PermissionRule[] | undefined): string[] {
    return rulesToLines(rules, (expanded) => (expanded === '**' ? '/**' : hostPatternToVirtual(expanded)));
}

export function policyText(
    endpoint: string,
    token: string,
    rules?: PermissionRule[],
    home?: string,
    opendeskDataDir?: string
): string {
    const quote = (value: string) => JSON.stringify(value);
    // Windows 侧工具链缓存重定向（与 linux-sandbox.ts 的 ~/.cache/opendesk-sandbox
    // 同语义）：npm/jest 缓存写放行到宿主持久目录，跨沙箱实例复用（首次才下载）。
    // home 为宿主用户目录（如 C:\Users\liyif），经 hostPatternToVirtual 映射为
    // /C/Users/liyif/... 虚路径；写放行早于兜底 write ask 命中。
    const cacheRoot =
        home && home.length > 0 ? hostPatternToVirtual(`${home.replace(/\\/g, '/')}/.cache/opendesk-sandbox/**`) : null;
    // 宿主用户 Temp（%TEMP%）：AppContainer 强制把沙箱内 %TEMP% 私有化，dynobox 在
    // 镜像层把私有 AC\Temp 的落点改写为宿主 Temp（跨实例共享）。此处放行写，使
    // jest transform 缓存（os.tmpdir()/jest）与 node-compile-cache 与宿主共用。
    // read 由兜底前的豁免清单放行（node 进程启动即读 Temp 下的 V8 编译缓存、
    // PowerShell 管道临时文件写后读回——漏放 read 会在 standard 模式逐次弹 ask）。
    const tempRoot =
        home && home.length > 0 ? hostPatternToVirtual(`${home.replace(/\\/g, '/')}/AppData/Local/Temp/**`) : null;
    // OpenDesk 框架自身数据目录（%APPDATA%\opendesk）+ 调试实例数据目录
    // （<dir>-debug，OPENDESK_DEBUG_MODE 的独立 userData）的沙箱规则单一来源
    // 见 opendeskDataDirRules（Windows/Linux 共用）：主实例写放行维持 logs/
    // artifacts/tasks 子目录粒度；调试实例整树放行（Cache/Local Storage 等
    // Electron 存储铺在其根上，沙箱内 npm run start 拉起调试实例的启动必需
    // IO，漏放会在 standard 模式逐次弹 write ask 卡死无人值守场景）。readonly
    // 模式整体跳过（外读写全拒，弹窗无意义）。
    const opendeskRoot = opendeskDataDir
        ? opendeskDataDir.replace(/\\/g, '/')
        : home && home.length > 0
          ? `${home.replace(/\\/g, '/')}/AppData/Roaming/opendesk`
          : null;
    const frameworkDataDirLines = opendeskRoot
        ? serializeOpendeskDataDirRules(
              opendeskDataDirRules(opendeskRoot, { mainWriteGranularity: 'subdirs' }),
              hostPatternToVirtual,
              quote
          )
        : [];
    // Windows 框架/PowerShell 启动时的静默写入路径（组件存储、缓存、Recent 跳转
    // 列表等）。这些路径在普通令牌下本就写不动（OS ACL 拒绝），放通只为免去每次
    // 触发 write ask 弹窗。顺序：用户 deny 规则仍在此之前（permissionRulesForSandbox
    // 按 deny > ask > allow 排序），系统放行不会覆盖用户显式拒绝。
    // 注意：$RECYCLE.BIN 不放通——回收站是误删数据的恢复区，agent 若可写就能清理
    // 整个回收站（数据风险）；而 --del-to-trash 写入回收站经 SHFileOperation 内部
    // 操作（hook 已用进程级 RecycleGuard 抑制，不做策略判定），本就无需放通。
    const systemWritePaths = [
        ...(home && home.length >= 2 ? [`/${home[0].toUpperCase()}/Windows/system32/catroot**`] : []),
        '/C/Windows/system32/catroot**', // Windows Update 组件存储（catroot/catroot2）
        // 系统 Temp（安装器/更新临时文件）：系统盘符随机器（泛化：从 home 盘符
        // 推导 %SystemRoot%，系统装在其他盘时 C: 版本可能不存在但不有害）
        ...(home && home.length >= 2 ? [`/${home[0].toUpperCase()}/Windows/Temp/**`] : []),
        '/C/Windows/Temp/**',
        '/C/ProgramData/Microsoft/Windows/Caches/**', // 系统级缓存
        '/C/Users/*/AppData/Local/Microsoft/Windows/Caches/**', // 用户级缓存
        '/C/Users/*/AppData/Roaming/Microsoft/Windows/Recent/**', // Recent/AutomaticDestinations
        // PowerShell 启动配置数据（框架静默写；家目录根/Roaming 根不放通——
        // 写探测由 hook 按"目录写探测"降级为 read，见 hooks_file.cpp）
        '/C/Users/*/AppData/Local/Microsoft/Windows/PowerShell/**',
        // Windows App Installer（winget 等组件）诊断日志目录：组件启动时静默写入，
        // 与 catroot/Caches 同类，放通不产生安全面（仅日志落盘）
        '/C/Users/*/AppData/Local/Packages/*/LocalState/DiagOutputDir/**',
        // Authenticode 签名校验缓存（CryptnetUrlCache）：.NET/PowerShell 校验下载
        // 证书时落盘 MetaData/<内容哈希> 文件，每次签名校验都写；read 已由
        // windowsRuntimeReadPatterns 放行，write 在此放行（纯缓存，路径为 GUID/
        // 哈希命名，用户不可读——此前每次启动 PowerShell 都对它弹 ask）
        '/C/Users/*/AppData/LocalLow/Microsoft/CryptnetUrlCache/**',
        // PowerShell 执行策略检测临时脚本落盘区（LocalLow\Temp，随机名形如
        // __PSScriptPolicyTest_<随机>.ps1）：引擎启动时创建/清理，放行写入
        // （对齐 tempRoot 的 %TEMP% 语义，仅 LocalLow 变体）
        '/C/Users/*/AppData/LocalLow/Temp/**'
    ];
    const policy = [
        'version = 1',
        'default = "deny"',
        '',
        '[ask]',
        `endpoint = ${quote(endpoint)}`,
        `token = ${quote(token)}`,
        // The UI allows five minutes, including queue time. Leave transport headroom.
        'timeout_ms = 330000',
        'cache_ttl_seconds = 0',
        'grant_ttl_seconds = 0',
        '',
        ...permissionRulesForSandbox(rules),
        // 工具链缓存目录写入放行（沙箱 env 重定向：npm_config_cache 等指向
        // ~/.cache/opendesk-sandbox/...，见 prepareDynamicSandbox）
        ...(cacheRoot ? [`[[rules]]\npath = ${quote(cacheRoot)}\naccess = "write"\nperm = "allow"`] : []),
        // 宿主用户 Temp 写入放行（镜像层共享 Temp 别名，见 dynobox Runner）
        ...(tempRoot ? [`[[rules]]\npath = ${quote(tempRoot)}\naccess = "write"\nperm = "allow"`] : []),
        // OpenDesk 框架自身数据目录（日志/任务产物/任务数据）写放行。
        // readonly 模式（全盘 write deny 用户规则在位）跳过——most-specific 下
        // 这些更具体的 allow 会架空 readonly 的写保护（与 Linux/OH 同理）。
        ...(!isReadonlyModeRules(rules) ? frameworkDataDirLines : []),
        // 系统维护路径写放通（见 systemWritePaths 注释；readonly 下保留——系统
        // 组件的自更新写入本就在 OS ACL 层被拒，deny 它们不增加保护只会制造
        // 噪声错误；readonly 的写保护针对用户数据区）
        ...systemWritePaths.map((path) => `[[rules]]\npath = ${quote(path)}\naccess = "write"\nperm = "allow"`),
        ...(isReadonlyModeRules(rules)
            ? [
                  // readonly：系统运行时 read allow（PATH 搜索的 stat 是 read，
                  // 全盘 read deny 会让 PowerShell 连 cmdlet 都加载不出来），然后
                  // 工作区外读写全拒（不弹 ask——readonly 无交互可用）。
                  // temp 读也要放行（PowerShell 管道临时文件写后需读回；tempRoot
                  // 的盘符/用户前缀已由 %TEMP% 展开泛化）。temp 的 write allow 在
                  // 前面已声明（tempRoot），most-specific 下胜过此处的全盘 deny。
                  ...(tempRoot ? [`[[rules]]\npath = ${quote(tempRoot)}\naccess = "read"\nperm = "allow"`] : []),
                  ...['/C/Windows/**', '/C/Program Files/**', '/C/Program Files (x86)/**', '/C/ProgramData/**'].flatMap(
                      (p) => [`[[rules]]\npath = ${quote(p)}\naccess = "read"\nperm = "allow"`]
                  ),
                  '[[rules]]',
                  'path = "/**"',
                  'access = "read"',
                  'perm = "deny"',
                  '',
                  '[[rules]]',
                  'path = "/**"',
                  'access = "write"',
                  'perm = "deny"',
                  ''
              ]
            : [
                  // 非 readonly：工作区外读走 ask（standard"工作空间外需确认"）。
                  // 系统运行时读放行（windowsRuntimeReadPatterns：系统目录、PATH 上
                  // 的一切目录（命令 PATH 搜索=逐目录 stat，实测每目录一次读 ask，
                  // 生成时展开当前 PATH——任何机器的工具布局都覆盖）、CryptoAPI
                  // 证书链缓存、.NET 运行时缓存）。读兜底按用户规则取值：
                  // solo/unlimited（全盘 read allow）用 allow（同长平局 ask>allow，
                  // ask 会架空全放行）；standard 用 ask。
                  ...windowsRuntimeReadPatterns(home).map(
                      (p) => `[[rules]]\npath = ${quote(p)}\naccess = "read"\nperm = "allow"`
                  ),
                  // Temp 读放行：node 进程启动即读 Temp 下的 V8 编译缓存
                  //（node-compile-cache），PowerShell 管道临时文件写后读回；
                  // 漏放会命中下方 /** read ask 兜底并逐次弹窗（与 readonly 分支
                  // 的 temp read allow、Linux 的 POSIX_TEMP_DIR_PATTERNS 双放行
                  // 语义对齐）
                  ...(tempRoot ? [`[[rules]]\npath = ${quote(tempRoot)}\naccess = "read"\nperm = "allow"`] : []),
                  ...POSIX_TEMP_DIR_PATTERNS.map(
                      (p) => `[[rules]]\npath = ${quote(p)}\naccess = "read"\nperm = "allow"`
                  ),
                  // 根目录 "/" 自身读放行：尾部 ** 不匹配目录自身，`/**` 兜底不再
                  // 命中 "/"，node/OpenSSL/Electron 运行时初始化会 open("/")——
                  // 无规则命中就落到 default deny，启动早期直接失败（与 Linux
                  // policyLinuxTail 里显式 path="/" read allow 同一个坑）。
                  // 只放行根目录本身：`path = "/"` 经组件化 glob 拆出 0 个组件，
                  // 仅与 "/" 相等，不会意外放行根下子树。
                  '[[rules]]',
                  'path = "/"',
                  'access = "read"',
                  'perm = "allow"',
                  '',
                  '[[rules]]',
                  'path = "/**"',
                  'access = "read"',
                  `perm = ${quote(readFallbackPerm(rules))}`,
                  '',
                  '[[rules]]',
                  'path = "/**"',
                  'access = "write"',
                  'perm = "ask"',
                  '',
                  '[[rules]]',
                  'path = "/**"',
                  'access = "execute"',
                  'perm = "allow"',
                  ''
              ])
    ].join('\n');
    // allow 的 `X/**` 补 `X`（尾部 ** 不覆盖目录自身，见 expandAllowTreeRules）
    return expandAllowTreeRules(policy);
}

/**
 * Windows 运行时读放行路径清单（standard 外读 ask 兜底下的豁免集）。
 * 全部从当前环境推导（盘符/用户/工具布局随机器变化，不硬编码）：
 * - 系统目录（Windows/Program Files/ProgramData，盘符从 home 推导）
 * - PSModulePath 用户模块目录（PowerShell 5.1/7 的模块搜索逐目录 stat）
 * - PATH 上的一切目录（命令 PATH 搜索 = 逐目录 stat，实测每目录一次读 ask，
 *   生成时展开当前 PATH——任何机器的工具布局都覆盖）
 * - CryptoAPI 证书链缓存（LocalLow/Microsoft/CryptnetUrlCache——签名校验必需）
 * - .NET/PowerShell 运行时缓存（AppData/Local/Microsoft）
 * 只放 read：这些目录的写仍由 ask/权限引擎管控（防运行时目录持久化攻击）。
 *
 * 路径格式：返回的每条规则都必须经 hostPatternToVirtual 转为沙箱虚拟路径
 * （/C/...）。此前直接拼接 `C:/Windows/**` 会经 normalizeVirtualPath 变成
 * `/C:/Windows/**`（盘符后带冒号），与 vpath `/C/Windows/**` 永不匹配——
 * 系统运行时读豁免整体失效，PowerShell/.NET 启动时 Defender 平台 DLL、证书
 * 缓存、模块分析缓存等每次访问都落到兜底 read ask（cache_ttl=0 不缓存，
 * 同一路径被反复询问，表现为删除命令时冒大量奇怪地址的 ask）。
 */
function windowsRuntimeReadPatterns(home?: string): string[] {
    const patterns: string[] = [];
    const virtualHome =
        home && home.length >= 2 ? `${home[0].toUpperCase()}:${home.slice(2).replace(/\\/g, '/')}` : null;
    if (virtualHome) {
        const sysDrive = `${virtualHome[0]}:`;
        for (const raw of [
            `${sysDrive}/Windows/**`,
            `${sysDrive}/Program Files/**`,
            `${sysDrive}/Program Files (x86)/**`,
            `${sysDrive}/ProgramData/**`,
            `${virtualHome}/AppData/Local/Microsoft/**`,
            `${virtualHome}/AppData/LocalLow/Microsoft/**`
        ]) {
            const virtual = hostPatternToVirtual(raw);
            if (virtual) patterns.push(virtual);
        }
        // PSModulePath 用户模块目录（Windows PowerShell 5.1 与 PowerShell 7 各一）：
        // 模块搜索对目录本身逐 stat，`/**` 规则只覆盖子树，须与 PATH 目录同样
        // 同时放行目录本身与子树
        for (const raw of [
            `${virtualHome}/Documents/WindowsPowerShell/Modules`,
            `${virtualHome}/Documents/PowerShell/Modules`
        ]) {
            const virtual = hostPatternToVirtual(raw);
            if (virtual) patterns.push(virtual, `${virtual}/**`);
        }
    }
    // Windows Shell 的 desktop.ini（文件夹视图元数据：图标/InfoTip/本地化
    // 名映射）读放行：进程内 Shell 组件初始化与文件对话框浏览时会探测任意
    // 位置的 desktop.ini（实测 jest worker 一次运行 22 个 worker 读已知文件
    // 夹 646 次，还含 Program Files 等非家目录位置），不放行则 standard 模式
    // 逐次命中 /** read ask 弹窗。按语义类别整类放行（`**` 匹配 0+ 组件，
    // 卷根到任意深度、任意盘符），不逐文件夹枚举。仅 read：desktop.ini 可
    // 劫持文件夹视图，写仍由兜底 ask 管控。用户显式 deny/ask 规则经
    // orderedRules 排序后导出；most-specific 下同 spec 平局取更严者，用户对具体
    // 路径的 deny 不会被这条更宽的 allow 顶掉（原生实测 deny 目录下的 desktop.ini
    // 仍 deny）。desktop.ini 是 Windows
    // Shell 特有文件，Linux/OH 策略不生成（本函数仅 Windows policyText 调用）。
    // 不依赖 home 推导，无条件生成。
    patterns.push('/**/desktop.ini');
    // PATH 展开：命令的 PATH 搜索逐目录 stat（观测证实每目录一次读 ask），
    // 目录本身与子树都放行（stat 命中目录本身，读文件命中子树）。
    for (const dir of (process.env.PATH || '').split(';')) {
        if (!dir) continue;
        const virtual = hostPatternToVirtual(path.win32.normalize(dir.trim()));
        if (!virtual) continue;
        patterns.push(virtual, `${virtual}/**`);
    }
    return patterns;
}

/** Linux 版策略文本：LD_PRELOAD 身份命名空间（路径无映射），规则 path 为宿主真实路径。 */
export function permissionRulesForSandboxLinux(rules: PermissionRule[] | undefined): string[] {
    return rulesToLines(rules, hostPatternToVirtualLinux);
}

/**
 * git 凭据与运行时读规则已迁移至 security/policies/git.ts（app 专属策略，
 * 注入 standard 模式权限引擎）。沙箱启动时 enforcer.getRules() 会把引擎全部
 * 规则（含 app 策略）经 permissionRulesForSandbox / permissionRulesForSandboxLinux
 * 导出为策略文本——单一来源，此处不再维护终端专用副本。
 * 注意：app 策略的凭据 ask 保护在导出后成为原生层 ask 规则；凭据读在沙箱内
 * 仍会弹窗确认（与引擎语义一致，用户确认一次即可记住）。
 */

/** 默认读放行兜底下的显式收窄：家目录内不允许读取的敏感路径 */
const SENSITIVE_HOME_DIRS = [
    '.ssh',
    '.aws',
    '.gnupg',
    '.netrc',
    '.kube',
    '.config/gcloud',
    '.config/gh',
    '.git-credentials'
];

/** 从 [ask] 到文件末尾的策略行（Linux / OpenHarmony 共用：两者都是 LD_PRELOAD
 * 身份命名空间，路径无映射，规则 path 直接用宿主真实路径）。区别仅在
 * `extraWritableDirs`（OH 版有应用沙箱 temp/cache 总是可写）。 */
function policyLinuxTail(
    quote: (value: string) => string,
    endpoint: string,
    token: string,
    workspaceRoot: string,
    rules?: PermissionRule[],
    home?: string,
    extraWritableDirs?: string[],
    opendeskDataDir?: string,
    readonlyMode?: boolean
): string[] {
    // 读兜底：readonly=deny（不弹窗）；solo/unlimited=allow（用户已全放行，
    // 同长平局下 ask 会架空）；standard=ask（"工作空间外需确认"）。
    const readAllowFallback = readFallbackPerm(rules);
    // 写兜底同理：solo/unlimited 的全盘 write allow 不能被兜底 ask 架空
    //（unlimited e2e U2 实测：工作区外写被 ask 拒）。readonly 不走这里（全盘
    // write deny 由用户规则+工作区重申承载）。
    const writeAllowFallback = hasGlobalWriteAllow(rules) ? 'allow' : 'ask';
    return [
        '',
        '[ask]',
        `endpoint = ${quote(endpoint)}`,
        `token = ${quote(token)}`,
        // The UI allows five minutes, including queue time. Leave transport headroom.
        'timeout_ms = 330000',
        'cache_ttl_seconds = 0',
        'grant_ttl_seconds = 0',
        '',
        ...permissionRulesForSandboxLinux(rules),
        // git 全局身份配置允许写（沙箱内 git commit 常用；凭据文件在敏感清单中已 deny）
        ...(home ? [`[[rules]]\npath = ${quote(`${home}/.gitconfig`)}\naccess = "write"\nperm = "allow"`] : []),
        // 家目录工具链安装根（<home>/usr/local）读取放行：鸿蒙 PC 上 python/node
        // 等工具链装在用户目录（/storage/Users/currentUser/usr/local/...），
        // node-gyp 探测 Python 读 pyvenv.cfg、解释器启动读 python3._pth 与标准库
        // 字节码缓存 lib/python3.x/encodings/_pycache__/*.pyc，不放行则每条
        // npm install 命令逐次弹 read ask。只放 read：写（篡改工具链/持久化）
        // 仍走兜底 ask/deny，与 --ro-dirs 工具链只读暴露同哲学。readonly 保留：
        // 与系统运行时/PATH 工具链读放行同理，工具链起不来则基础命令都无法执行。
        ...(home ? [`[[rules]]\npath = ${quote(`${home}/usr/local/**`)}\naccess = "read"\nperm = "allow"`] : []),
        // 家目录敏感路径读 deny（默认读放行，须显式收窄私密文件）
        ...(home
            ? SENSITIVE_HOME_DIRS.map(
                  (dir) => `[[rules]]\npath = ${quote(`${home}/${dir}/**`)}\naccess = "read"\nperm = "deny"`
              )
            : []),
        // darwin exec 重签缓存读写放行：darwin 动态沙箱 exec 平台二进制（/usr/bin/grep
        // 等）时 dylib 复制+ad-hoc 重签到 ~/Library/Caches/com.opendesk.sandbox/exec，
        // dyld 随后加载副本本体与 Info.plist——无 read 规则时 standard 命中 /** read
        // ask，每次 exec 都弹"奇怪的 cache 读"审批。写同样放行：目录是框架自身的
        // exec 重签缓存（SHA-256 内容寻址，条目名与源二进制哈希强绑定），沙箱内
        // 篡改副本只会让自身 exec 的重签链路失效，不影响宿主（宿主启动 shell 由
        // TS 侧 prepareShellForSandbox 独立重签）。Linux/OHOS 家目录无此路径，规则
        // 不命中，无副作用。readonly 同样保留：副本读被 deny 时 dyld 加载失败，
        // readonly 连基础命令都执行不了。
        ...(home
            ? [
                  `[[rules]]\npath = ${quote(`${home}/Library/Caches/com.opendesk.sandbox/**`)}\naccess = "read"\nperm = "allow"`,
                  `[[rules]]\npath = ${quote(`${home}/Library/Caches/com.opendesk.sandbox/**`)}\naccess = "write"\nperm = "allow"`
              ]
            : []),
        // 工具链缓存目录写入放行（linux-sandbox/openHarmony-sandbox 的 env
        // 重定向：CARGO_HOME/npm_config_cache/GOCACHE 等指向
        // ~/.cache/opendesk-sandbox/...）
        ...(home
            ? [`[[rules]]\npath = ${quote(`${home}/.cache/opendesk-sandbox/**`)}\naccess = "write"\nperm = "allow"`]
            : []),
        // macOS 系统 Python 字节码缓存（com.apple.python）——不放行则每次 import
        // django 等大框架都重新编译字节码，migrate/runserver 会慢到卡死。
        // read 也要放行：解释器启动即探测该目录下 CLT 标准库的 .pyc（如 io.cpython-39.pyc），
        // read 被拦会让 python3 -c 直接挂（比 write 缺失更早触发）。
        ...(home
            ? [
                  `[[rules]]\npath = ${quote(`${home}/Library/Caches/com.apple.python/**`)}\naccess = "write"\nperm = "allow"`,
                  `[[rules]]\npath = ${quote(`${home}/Library/Caches/com.apple.python/**`)}\naccess = "read"\nperm = "allow"`
              ]
            : []),
        // OpenDesk 自身数据目录（logs/artifacts/tasks 等框架运行期写入）+ 调试
        // 实例数据目录（<dir>-debug）的沙箱规则：单一来源见 opendeskDataDirRules
        // （与 Windows policyText 共用；Linux 主实例按历史行为整树写放行）。
        // 未显式传入 opendeskDataDir 时按默认布局 ~/.opendesk 推导。
        // readonlyMode：整体跳过（readonly 下框架数据目录同样不可写——模式承诺
        // "禁止任何写入"，这条规则会架空同区域的全盘 deny）。
        ...(home && !readonlyMode
            ? serializeOpendeskDataDirRules(
                  opendeskDataDirRules(`${(opendeskDataDir ?? `${home}/.opendesk`).replace(/\/+$/, '')}`, {
                      mainWriteGranularity: 'tree'
                  }),
                  hostPatternToVirtualLinux,
                  quote
              )
            : []),
        // 任务工作区写入放行（早于兜底 write ask 命中）。
        // readonlyMode：用户规则含全盘 write deny（readonly 模式签名）时
        // 不追加——most-specific 下更具体的 workspace allow 会架空全盘 deny。
        ...(readonlyMode
            ? []
            : ['[[rules]]', `path = ${quote(`${workspaceRoot}/**`)}`, 'access = "write"', 'perm = "allow"', '']),
        // 额外可写目录（OpenHarmony 应用沙箱 temp/cache 等；须在兜底 write ask 之前）
        ...(extraWritableDirs ?? []),
        // 跨平台临时目录（shell 管道/heredoc/编译器落盘区；泛化清单见
        // POSIX_TEMP_DIR_PATTERNS）。readonly 模式下这些目录**读写 allow**：
        // 管道命令的临时文件必须可落盘（盘符/路径差异已由清单泛化，Windows 的
        // %TEMP% 由 policyText 的 tempRoot 覆盖）。
        ...POSIX_TEMP_DIR_PATTERNS.flatMap((p) => [
            `[[rules]]\npath = ${quote(p)}\naccess = "write"\nperm = "allow"`,
            `[[rules]]\npath = ${quote(p)}\naccess = "read"\nperm = "allow"`
        ]),
        // /dev 终端与黑洞设备读写放行（standard 的 `/** write ask` 会让每条
        // `>/dev/null` 重定向都弹窗；readonly 亦保留——黑洞/终端 IO 无持久化面）
        ...[...POSIX_DEV_DEVICES, ...POSIX_DEV_TREES].flatMap((p) => [
            `[[rules]]\npath = ${quote(p)}\naccess = "write"\nperm = "allow"`,
            `[[rules]]\npath = ${quote(p)}\naccess = "read"\nperm = "allow"`
        ]),
        // /proc 进程自我管理文件写放行（非 readonly）：沙箱内工具链（JVM、部分
        // node 原生模块、监控脚本等）启动时写自己/子进程的 oom_score_adj 调整
        // OOM 优先级，standard 的兜底 `/** write ask` 会对每次写都弹窗（观测弹窗
        // 路径 /proc/474177/oom_score_adj）。该写只影响进程在 OOM 时被选中的顺
        // 序：无数据读取面、无持久化面；真实写权限仍由 OS DAC 管控（跨 uid 写
        // 本就被内核拒绝），策略放行只消除弹窗。/proc 读已由
        // LINUX_SYSTEM_READ_PREFIXES 与 native sys_read 放行；/proc/sys 等内核
        // 参数不放行（系统配置篡改面），仍走兜底 ask。readonly 跳过（模式承诺
        // 禁止任何写入）。
        ...(!readonlyMode
            ? ['/proc/*/oom_score_adj', '/proc/*/task/*/oom_score_adj'].map(
                  (p) => `[[rules]]\npath = ${quote(p)}\naccess = "write"\nperm = "allow"`
              )
            : []),
        // readonly：工作区 write deny 重申（在 temp allow 之后）——工作区恰位于
        // 临时目录之下时（测试特例/用户把项目放进 /tmp），temp 的更宽 allow
        // 会顶掉全盘 deny；工作区前缀比 /tmp/** 更具体，写保护恢复。
        ...(readonlyMode
            ? ['[[rules]]', `path = ${quote(`${workspaceRoot}/**`)}`, 'access = "write"', 'perm = "deny"']
            : []),
        '',
        ...(readonlyMode
            ? [
                  // readonly 模式：工作区外读写一律拒绝（不弹 ask——readonly 无交互
                  // 可用，弹窗只会卡死无人值守会话；"工作区外需确认"的确认途径是
                  // 建议用户切换模式）。temp/工作区 read allow（更具体）已放行所需路径。
                  //
                  // 系统运行时路径 read allow：PATH 搜索（sh 找 cat/ls）是 read stat，
                  // 全盘 read deny 会连 /usr/bin/cat 都找不到（readonly 仍需基础工具
                  // "检查工作区内容"）。清单与 core 的 system_read 内建前缀一致。
                  ...LINUX_SYSTEM_READ_PREFIXES.flatMap((p) => [
                      `[[rules]]\npath = ${quote(`${p}/**`)}\naccess = "read"\nperm = "allow"`,
                      `[[rules]]\npath = ${quote(p)}\naccess = "read"\nperm = "allow"`
                  ]),
                  // PATH 上工具链目录（nvm/pyenv 等家目录布局）的打开读取放行
                  //（readonly 保留：只读放行，工具自检 execPath/dlopen 必需）
                  ...linuxRuntimeReadPatterns().map(
                      (p) => `[[rules]]\npath = ${quote(p)}\naccess = "read"\nperm = "allow"`
                  ),
                  // shell 启动文件（zsh/bash 的 rc 文件在家目录）：shell 起不来一切
                  // 免谈。macOS 上 zsh 读 ~/.zshenv 等，bash 读 ~/.profile 等。
                  ...(home
                      ? ['.zshenv', '.zprofile', '.zshrc', '.zlogin', '.profile', '.bash_profile', '.bashrc'].flatMap(
                            (rc) => [`[[rules]]\npath = ${quote(`${home}/${rc}`)}\naccess = "read"\nperm = "allow"`]
                        )
                      : []),
                  '[[rules]]',
                  'path = "/**"',
                  'access = "read"',
                  'perm = "deny"',
                  '',
                  '[[rules]]',
                  'path = "/**"',
                  'access = "write"',
                  'perm = "deny"',
                  ''
              ]
            : [
                  // 非 readonly：工作区外读走 ask（standard 模式"工作空间外需确认"
                  // 的落实——ask 经 decide 端点查权限引擎，未命中走用户审批）。
                  // 必须先放行的读（most-specific 下更具体，先于 ask 兜底声明即可，
                  // 顺序无关但集中声明便于阅读）：
                  //   1. 系统运行时路径（PATH 搜索的 stat 是 read——全盘 read ask
                  //      会让每个命令的 PATH 搜索都弹窗，shell 完全不可用）；
                  //   2. shell 启动文件（zsh/bash 的 rc 文件在家目录）；
                  //   3. 临时目录（管道/heredoc/编译器落盘区）。
                  //   工作区内读由用户规则（workspace read allow）覆盖。
                  // 这些清单对 solo/unlimited 同样无害（allow 幂等）。
                  ...LINUX_SYSTEM_READ_PREFIXES.flatMap((p) => [
                      `[[rules]]\npath = ${quote(`${p}/**`)}\naccess = "read"\nperm = "allow"`,
                      `[[rules]]\npath = ${quote(p)}\naccess = "read"\nperm = "allow"`
                  ]),
                  // PATH 上工具链目录的打开读取（nvm/pyenv 等家目录布局；node 启动
                  // 即读自身二进制与随附库，不在系统前缀内会逐次弹外读 ask）
                  ...linuxRuntimeReadPatterns().map(
                      (p) => `[[rules]]\npath = ${quote(p)}\naccess = "read"\nperm = "allow"`
                  ),
                  // 注：bash 的 PATH 搜索（逐目录 stat 候选命令）与 cwd 祖先链
                  // stat、/selinux 探测不再需要策略规则——native preload 层对
                  // stat 家族统一改为 deny-only（不参与 allow/ask），见
                  // native/openharmony/sandbox/src/preload.c 的 gate_meta_read。
                  // 此处只放行"打开读取内容"所需的系统运行时路径。
                  ...(home
                      ? ['.zshenv', '.zprofile', '.zshrc', '.zlogin', '.profile', '.bash_profile', '.bashrc'].flatMap(
                            (rc) => [`[[rules]]\npath = ${quote(`${home}/${rc}`)}\naccess = "read"\nperm = "allow"`]
                        )
                      : []),
                  ...POSIX_TEMP_DIR_PATTERNS.map(
                      (p) => `[[rules]]\npath = ${quote(p)}\naccess = "read"\nperm = "allow"`
                  ),
                  // 根目录 "/" 目录项打开读取放行：node/OpenSSL 等运行时初始化会
                  // open("/")（与 openssl.cnf 配置加载同批次探测），standard 模式
                  // 下兜底 read ask 会挂起 300s 后 fail-closed deny，node 启动早期
                  // V8 tracing 初始化随之崩溃（darwin 实测）。只放行根目录本身
                  //（path="/" 不展开子路径），子路径仍走既有前缀规则与 ask 兜底。
                  // 匹配语义依赖 native dbox_glob_match 的组件化 glob（policy.c）：
                  // pattern "/" 经 comps_split 拆出 0 个组件，仅与同样 0 组件的
                  // 路径 "/" 相等（match_list(np=0,nt=0) 成立）；"/usr" 等 1+ 组件
                  // 路径一律不命中。故本规则不会意外放行全盘——若未来要放行根下
                  // 子树，须显式新增 path="/**" 规则，勿改动本行语义。
                  '[[rules]]',
                  `path = ${quote('/')}`,
                  'access = "read"',
                  'perm = "allow"',
                  '',
                  '[[rules]]',
                  'path = "/**"',
                  'access = "read"',
                  // solo/unlimited 已有全盘 read allow：兜底用 allow（同长平局
                  // ask>allow，用 ask 会架空用户的全放行语义）。standard 用 ask
                  //（"工作空间外需确认"）。
                  `perm = ${quote(readAllowFallback)}`,
                  '',
                  '[[rules]]',
                  'path = "/**"',
                  'access = "write"',
                  `perm = ${quote(writeAllowFallback)}`,
                  ''
              ]),
        '[[rules]]',
        'path = "/**"',
        'access = "execute"',
        'perm = "allow"',
        ''
    ];
}

/**
 * Linux 版策略文本：LD_PRELOAD 拦截（与 OpenHarmony 版同构）。
 *
 * 路径语义：沙箱内路径与宿主完全一致（无 FUSE 根/局部视图概念），规则 path
 * 直接是宿主真实路径。系统运行时读/执行由内建 system_read 清单放行；写工作区
 * 放行、其余询问。
 *
 * `opendeskDataDir`：OpenDesk 数据目录（<opendesk>/），用于回收站写保护 deny。
 */
export function policyTextLinux(
    endpoint: string,
    token: string,
    workspace: string,
    rules?: PermissionRule[],
    home?: string,
    opendeskDataDir?: string,
    native?: {
        runtimePaths: { readExecute: string[]; writable: string[] };
        readOnly: boolean;
    }
): string {
    const quote = (value: string) => JSON.stringify(value);
    const workspaceRoot = workspace.replace(/\/+$/, '') || '/';
    const policy = [
        'version = 1',
        'default = "deny"',
        '',
        // LD_PRELOAD 身份命名空间：沙箱内路径与宿主完全一致，无需 roots 映射。
        ...policyLinuxTail(
            quote,
            endpoint,
            token,
            workspaceRoot,
            rules,
            home,
            undefined,
            opendeskDataDir,
            isReadonlyModeRules(rules) || native?.readOnly === true
        ),
        ...(native ? nativeRuntimeRules(native, rules) : [])
    ].join('\n');
    // allow 的 `X/**` 补 `X`（尾部 ** 不覆盖目录自身，见 expandAllowTreeRules）
    return expandAllowTreeRules(policy);
}

/** Add only host-declared runtime paths; an explicit deny must never be replaced by a runtime allowance. */
function nativeRuntimeRules(
    native: { runtimePaths: { readExecute: string[]; writable: string[] }; readOnly: boolean },
    rules?: PermissionRule[]
): string[] {
    const lines: string[] = [];
    const add = (root: string, action: string, effect: string) => {
        lines.push(
            `[[rules]]\npath = ${JSON.stringify(root)}\naccess = ${JSON.stringify(action)}\nperm = ${JSON.stringify(effect)}`
        );
    };
    const paths = (input: string[]) => {
        if (!Array.isArray(input)) throw new Error('Invalid native sandbox runtime paths');
        return [
            ...new Set(
                input.map((value) => {
                    if (typeof value !== 'string' || !path.posix.isAbsolute(value) || /[?*[\]{}\n\r\0]/.test(value))
                        throw new Error('Invalid native sandbox runtime path');
                    const normalized = path.posix.normalize(value).replace(/\/+$/, '');
                    if (!normalized) throw new Error('Native sandbox runtime cannot grant the filesystem root');
                    return normalized;
                })
            )
        ];
    };
    const denied = (root: string, action: string) =>
        (rules ?? []).some((rule) => {
            if (
                rule.effect !== 'deny' ||
                !['file', '*'].includes(rule.resourceType) ||
                (rule.action !== action && rule.action !== '*')
            )
                return false;
            return expandPermissionPattern(rule.pathPattern).some((pattern) => {
                const normalized = hostPatternToVirtualLinux(pattern);
                if (!normalized) return false;
                if (picomatch(normalized, { dot: true })(root)) return true;
                // A wildcard deny above this runtime may match descendants with lower native specificity.
                // Keep the request explicit instead of broadening access in that ambiguous overlap.
                const wildcard = normalized.search(/[?*[\]{}]/);
                if (wildcard < 0) return false;
                const prefix = normalized.slice(0, wildcard).replace(/\/+$/, '');
                return root === prefix || root.startsWith(prefix + '/');
            });
        });
    for (const root of paths(native.runtimePaths.readExecute)) {
        for (const action of ['read', 'execute']) {
            if (denied(root, action)) continue;
            add(root, action, 'allow');
            add(`${root}/**`, action, 'allow');
        }
    }
    const writable = paths(native.runtimePaths.writable);
    if (!native.readOnly)
        for (const root of writable) {
            for (const action of ['read', 'write']) {
                if (denied(root, action)) continue;
                add(root, action, 'allow');
                add(`${root}/**`, action, 'allow');
            }
        }
    // Existing shell policy omits execute declarations; native runtime grants must still honor explicit execute denies.
    for (const rule of rules ?? [])
        if (
            rule.effect === 'deny' &&
            ['file', '*'].includes(rule.resourceType) &&
            ['execute', '*'].includes(rule.action)
        ) {
            for (const pattern of expandPermissionPattern(rule.pathPattern)) {
                const mapped = hostPatternToVirtualLinux(pattern);
                if (mapped) add(mapped, 'execute', 'deny');
            }
        }
    return lines;
}

/**
 * 用户规则是否对**所有路径**显式 read allow（solo/unlimited 模式的签名形态）。
 * 此时读兜底用 allow 而非 ask——most-specific 同长平局取 deny > ask > allow，
 * 兜底 ask 会把用户的全盘 read allow 顶成 ask（solo/unlimited 的"全放行"
 * 语义被架空，外读开始弹窗）。
 */
function hasGlobalReadAllow(rules?: PermissionRule[]): boolean {
    return (rules ?? []).some(
        (r) =>
            (r.resourceType === 'file' || r.resourceType === '*') &&
            (r.action === 'read' || r.action === '*') &&
            (r.pathPattern === '**' || r.pathPattern === '/**') &&
            r.effect === 'allow'
    );
}

/** 用户规则是否对**所有路径**显式 write allow（solo/unlimited 签名）。 */
function hasGlobalWriteAllow(rules?: PermissionRule[]): boolean {
    return (rules ?? []).some(
        (r) =>
            (r.resourceType === 'file' || r.resourceType === '*') &&
            (r.action === 'write' || r.action === '*') &&
            (r.pathPattern === '**' || r.pathPattern === '/**') &&
            r.effect === 'allow'
    );
}

/**
 * 读兜底规则取值：readonly=deny（不弹窗）；solo/unlimited（用户已全放行）=
 * allow（most-specific 同长平局取 deny > ask > allow，兜底 ask 会架空用户的
 * 全放行语义）；standard=ask（"工作空间外需确认"）。
 */
function readFallbackPerm(rules?: PermissionRule[]): 'allow' | 'ask' | 'deny' {
    return isReadonlyModeRules(rules) ? 'deny' : hasGlobalReadAllow(rules) ? 'allow' : 'ask';
}

/**
 * 用户规则是否呈 readonly 模式的签名形态（全盘 write deny **且** read 只允许
 * 工作区——即不存在全盘 read allow）。此时：
 * - 策略尾部的"工作区 write allow"不得追加（most-specific 下会架空全盘 deny）；
 * - `/** read allow` 兜底改为 `/** read deny`（readonly 不弹窗外读：模式语义
 *   是"工作空间外读写全部拒绝"，ask 即弹窗，readonly 无交互可用）；
 * - 临时目录读写 allow 保留（shell 管道/heredoc 仍需要）。
 *
 * 注意不能只看 write deny：审计类自定义模式（全盘 write deny + 全盘 read
 * allow）的读路径依赖外读放行，套用 readonly 的 read deny 会破坏其语义。
 */
export function isReadonlyModeRules(rules?: PermissionRule[]): boolean {
    const list = rules ?? [];
    const has = (action: string, effect: 'allow' | 'deny', allPath: boolean) =>
        list.some(
            (r) =>
                (r.resourceType === 'file' || r.resourceType === '*') &&
                (r.action === action || r.action === '*') &&
                (allPath ? r.pathPattern === '**' || r.pathPattern === '/**' : false) &&
                r.effect === effect
        );
    return has('write', 'deny', true) && !has('read', 'allow', true);
}

/**
 * 跨平台临时目录模式清单（泛化形态）。
 *
 * 这些路径是 shell 管道/heredoc/编译器/包管理器的落盘工作区（bash here-doc 的
 * /tmp 临时文件、sort 的 /var/tmp 暂存、/dev/shm 共享内存段、macOS 的 Darwin
 * per-user 临时区），不放行则管道与自动工具在沙箱内卡死。
 *
 * 盘符/路径差异的泛化：
 * - Windows 由 policyText 的 tempRoot（%TEMP% 展开，盘符随机器）覆盖，不在本清单；
 * - macOS 的 /tmp 与 /private/tmp 是同一路径的别名（符号链接），/private/var/
 *   folders/** 是 Darwin 的 per-user 临时区（os.tmpdir() 的宿主）；
 * - Linux 的 /tmp 与 /dev/shm 由发行版普遍提供，/var/tmp 供大文件暂存。
 */
const POSIX_TEMP_DIR_PATTERNS: string[] = [
    '/tmp/**',
    '/var/tmp/**',
    '/private/var/tmp/**',
    '/private/var/folders/**',
    '/dev/shm/**'
];

/**
 * 系统运行时读放行前缀（Linux / OpenHarmony 共用，与 native core 的 system_read
 * 内建清单对齐并扩展）。这些目录是进程启动时 shell / 动态链接器 / 系统库初始化的
 * 必读路径（PATH 搜索的 stat、/etc 配置、/system 运行时、SELinux/hilog 探测等），
 * 若不放行 read，**每次 spawn 进程都会对它们逐个触发 ask**（cache_ttl=0 不缓存），
 * 表现为任何命令都异常缓慢/超时（BUG：任务里 find 家目录触发 2000+ 次无关 ask）。
 *
 * 与 native policy.c `dbox_system_allow` 的 sys_read 清单保持一致：
 * - /usr /bin /sbin /lib /lib32 /lib64 /opt /system /etc /dev 为基础前缀；
 * - OpenHarmony 系统运行时根为 /system（与 /bin、/lib64 等互为 symlink，策略按
 *   解析后的真实路径求值，须把真实前缀列出）；
 * - /sys 与 /proc 为内核运行时探测（SELinux 状态、崩溃处理钩子、mounts 等），
 *   find/ls/任何命令启动时系统库都会 stat 它们；只放行 read，写/执行仍受管控。
 * 注意：只对 read 放行，execute 由 sys_exec_prefix 另行管控，避免把 /proc、/sys
 * 中的可执行内容（如 /proc/self/exe）纳入执行白名单。
 */
const LINUX_SYSTEM_READ_PREFIXES = [
    '/usr',
    '/bin',
    '/sbin',
    '/lib',
    '/lib32',
    '/lib64',
    '/opt',
    '/system',
    '/etc',
    '/dev',
    '/run',
    '/sys',
    '/proc',
    '/data/service',
    // OpenHarmony：npm/node/python 等工具链以独立 bundle 应用数据形式装在
    // /data/app 下（如 /data/app/node.org/node_v24.13.0/lib/node_modules/npm/、
    // /data/app/python.org/python_3.12.9/...）。npm install 必读工具链自身代码，
    // 逐 bundle 枚举会随工具链迁移频繁补洞，故放行整棵应用数据根 read。
    // 安全依据（真机实测）：OpenDesk 是 normal_hap 域普通应用（无特权能力），
    // dynobox 拦截层不越权 OS 的 DAC+SELinux——第三方 bundle 数据在内核层即被
    // 隔离（shell 实测 /data/app/el2/100/<其他bundle> 全部不可见），策略放行只
    // 消除弹窗、不扩大真实可读面。只 read：写（篡改任意应用数据）仍走兜底
    // ask/deny。Linux/darwin 无 /data/app，规则不命中，无副作用。
    '/data/app',
    // macOS 系统运行时（/system 是 OpenHarmony 布局，macOS 为大写 /System——
    // 大小写敏感匹配，缺大写形态则 LaunchServices 初始化读
    // /System/Library/Frameworks/.../Info.plist 逐次弹 ask）
    '/System',
    // macOS：CommandLineTools 运行时（python3 等系统工具的标准库/框架装在
    // /Library/Developer/CommandLineTools 下——CLT python3 启动即读
    // .../Python3.framework/Versions/3.9/lib/python3.9/io.py，不放行 read
    // 则解释器 import io 直接 EACCES 挂死）。/Library 整树 read：os_log 初始化
    // 读 /Library/Preferences/Logging/com.apple.diagnosticd.filter.plist 等系统
    // 偏好，逐次弹 ask。Linux/OHOS 无这些前缀，规则不命中，无副作用。
    '/Library',
    // macOS：node ICU 初始化读 /var/db/timezone/icutz/icutz44l.dat（tzdata 运行时）
    '/var/db/timezone'
];

/**
 * Linux 运行时工具链读放行（对齐 Windows windowsRuntimeReadPatterns 的角色）：
 * 展开当前 PATH——用户工具链（nvm/pyenv/rustup/conda 等）普遍位于家目录而非
 * 系统前缀，其可执行文件与随附动态库/资源的**打开读取**（open64 read，非
 * stat——stat 家族由 native deny-only 承载，与已移除的 stat 补丁规则无关）
 * 不在 LINUX_SYSTEM_READ_PREFIXES 内，standard 模式下会逐次弹外读 ask
 * （node 放在 ~/.nvm 时首个命令即弹）。只放 read；写仍由兜底 ask 管控
 * （防工具链目录持久化）。
 */
function linuxRuntimeReadPatterns(): string[] {
    const patterns: string[] = [];
    for (const dir of (process.env.PATH || '').split(':')) {
        const trimmed = dir.trim();
        if (!trimmed || !trimmed.startsWith('/')) continue;
        const normalized = path.posix.normalize(trimmed).replace(/\/+$/, '');
        if (!normalized || patterns.includes(normalized)) continue;
        patterns.push(normalized, `${normalized}/**`);
        // 工具链安装根数据目录读放行：PATH 目录通常是 <prefix>/bin（或 sbin），
        // 但 bash 等工具启动时还会读安装根的 share/（locale/terminfo/completion）
        // 与 lib/（loadable builtins/动态库）——只放行 bin/** 会让这些数据目录
        // 每次启动都触发 read ask（回归：鸿蒙 lycium bash 读
        // usr/bash/arm64-v8a/share/locale/locale.alias 弹窗）。
        // 上溯：bin/sbin/libexec 命名的目录取其父级为安装根；其他命名视为自身即
        // 安装根（PATH 可能直接指向工具根目录）。已被系统前缀覆盖的安装根跳过，
        // 避免冗余导出（/usr/** 已含 /usr/local/** 等）。
        const base = path.posix.basename(normalized);
        const prefix =
            base === 'bin' || base === 'sbin' || base === 'libexec' ? path.posix.dirname(normalized) : normalized;
        if (!prefix || prefix === '/') continue;
        if (LINUX_SYSTEM_READ_PREFIXES.some((sys) => prefix === sys || prefix.startsWith(`${sys}/`))) continue;
        for (const sub of ['share', 'lib']) {
            const p = `${prefix}/${sub}/**`;
            if (!patterns.includes(p)) patterns.push(p);
        }
    }
    return patterns;
}

/**
 * /dev 终端与黑洞设备（对齐 native core `dbox_system_allow` 的 tty_dev/null
 * 内建语义：终端设备 read+write、/dev/null 是"重定向必须不失败"的黑洞）。
 * 策略表若不放行，standard 的 `/** write ask` 兜底会让**每条带 `>/dev/null`
 * 重定向的命令**都触发 ask 弹窗（实测 shell 会话一次运行 10+ 次）。这些写入
 * 无持久化面（黑洞/终端 IO），readonly 模式同样保留。
 * /dev/binder、/dev/ashmem、/dev/full 同为进程级设备（IPC、匿名共享内存、
 * 写满即 ENOSPC 的测试节点），放行避免每次访问都绕一趟 decide 端点。
 *
 * 注意：本清单与权限引擎的设备节点清单（utils/permissionRules.ts 的
 * DEVICE_NODE_PATTERNS）是两份独立维护的列表，新增设备时须同时改两处——引擎
 * 那份会被 Plan/Explore 等只读模式复用，口径比这里更严。TODO: 后续收敛成一份
 * 共享来源，消除漂移。`/dev/shm/**` 两处都不在设备清单里：它属临时目录语义
 * （本文件的 POSIX_TEMP_DIR_PATTERNS、引擎的 getAllTempDirs()）。
 */
const POSIX_DEV_DEVICES = [
    '/dev/null',
    '/dev/tty',
    '/dev/console',
    '/dev/ptmx',
    '/dev/binder',
    '/dev/ashmem',
    '/dev/full'
];
const POSIX_DEV_TREES = ['/dev/pts/**'];

/** OpenHarmony 版策略文本：LD_PRELOAD 身份命名空间（路径无映射），不含
 * `[[roots]]`（LD_PRELOAD 版 native 无路径映射，见 policy.c）。其余规则与
 * Linux 版一致——规则 path 均为宿主真实路径。
 * `writableDirs`：应用沙箱 temp/cache 等目录总是可读可写（无需 ask）。 */

export function policyTextOpenHarmony(
    endpoint: string,
    token: string,
    workspace: string,
    rules?: PermissionRule[],
    home?: string,
    writableDirs?: string[]
): string {
    const quote = (value: string) => JSON.stringify(value);
    const workspaceRoot = workspace.replace(/\/+$/, '') || '/';
    const writable =
        writableDirs && writableDirs.length > 0
            ? writableDirs
                  .filter((dir) => dir && dir.startsWith('/'))
                  .flatMap((dir) => [
                      `[[rules]]\npath = ${quote(`${dir}/**`)}\naccess = "write"\nperm = "allow"`,
                      // 读同样放行：系统 smart shell 桥接 FIFO（smartshell_fifo_<pid>）
                      // 位于应用沙箱 cache 目录，沙箱内命令读它拿 I/O，只放行写会落到
                      // 兜底 read ask，每条命令都弹一次（注释承诺"总是可读可写"）
                      `[[rules]]\npath = ${quote(`${dir}/**`)}\naccess = "read"\nperm = "allow"`
                  ])
            : [];
    const policy = [
        'version = 1',
        'default = "deny"',
        '',
        // LD_PRELOAD 身份命名空间：沙箱内路径与宿主完全一致，无需 roots 映射。
        // 系统运行时读/执行由内建 system_read 清单放行（与 Windows/Linux 对齐）。
        // 应用沙箱 temp/cache 总是可读可写（早于兜底 write ask）。
        ...policyLinuxTail(
            quote,
            endpoint,
            token,
            workspaceRoot,
            rules,
            home,
            writable,
            undefined,
            isReadonlyModeRules(rules)
        )
    ].join('\n');
    // allow 的 `X/**` 补 `X`（尾部 ** 不覆盖目录自身，见 expandAllowTreeRules）
    return expandAllowTreeRules(policy);
}
