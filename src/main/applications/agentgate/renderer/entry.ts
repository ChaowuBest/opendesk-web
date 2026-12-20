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

import { escapeHtml } from '../../../../common/utils/escape.js';
import {
    bindDropdownSelects,
    renderDropdownSelect,
    updateDropdownSelect
} from '../../../../renderer/components/dropdown-select.js';
import dropdownCss from '../../../../renderer/styles/dropdown.css?inline';
import { showConfirmModal } from '../../../../renderer/components/confirmModal';

// AgentGate 服务地址。
// bridge 用 findFreePort 给 agent-gate 分配动态端口（9100 被占则递增），
// renderer 必须运行时查 bridge 拿真实端口，否则 9100 被占时 dashboard 健康检测连不上 → 显示"未连接"。
// 优先级：AGENT_GATE_URL 环境变量 > bridge 动态端口 > 兜底 9100
const FALLBACK_BASE_URL = 'http://127.0.0.1:9100';

/**
 * 实时状态表格的**默认列宽**（列索引 → 像素，与 CSS nth-child 规则保持一致）。
 * 「重置列宽」直接按这份数据设置内联宽度——不依赖 CSS 兜底，
 * 避免清空存储后因样式层级差异出现列宽错乱。
 * 索引（0-based DOM th 索引）：0 复选框 / 1 时间 / 2 智能体 / 3 会话 /
 *       4 工具 / 5 命令 / 6 决策 / 7 风险 / 8 异步 L3 / 9 延迟 /
 *       10 原因 / 11 详情 / 12 操作
 */
const DEFAULT_CALLS_COL_WIDTHS: Record<string, number> = {
    '1': 123,
    '2': 94,
    '3': 162,
    '4': 178,
    '5': 425,
    '6': 76,
    '7': 70,
    '8': 96,
    '9': 140,
    '10': 402,
    '11': 66,
    '12': 117
};

/** 当前列宽持久化 key（列序变化时换 key，避免旧值按索引错位） */
const CALLS_COL_WIDTHS_KEY = 'agentgate-calls-colwidths-v3';
/** 「设为默认列宽」持久化 key（与当前宽度缓存分开，重置时不受影响） */
const CALLS_COL_DEFAULTS_KEY = 'agentgate-calls-colwidths-default-v4';

/** 缓存最近一次从 bridge 拿到的端口，供同步代码路径（如 _loadDash）使用 */
let _cachedGatePort: number | null = null;

/**
 * 主进程 webRequest 注入器会按「顶层应用窗口 / 内部 dashboard·console iframe」
 * 统一补 Authorization，renderer 不再持有 token，也不再把 token 拼进 URL。
 * 保留空实现是为了让调用点的 headers 形状不变。
 */
function authHeadersSync(): Record<string, string> {
    return {};
}

/**
 * 取一次 bridge 状态并缓存端口。
 * callMainWorld 不同封装层可能返回 `{status,data}` 或已解包的对象，两种都兼容。
 */
async function readBridgeStatus(): Promise<any> {
    try {
        const raw = await (window as any).applicationAPI?.callMainWorld('getBridgeStatus');
        return raw?.data ?? raw;
    } catch {
        return undefined;
    }
}

async function resolveBaseUrl(): Promise<string> {
    if (typeof process !== 'undefined' && process.env?.AGENT_GATE_URL) return process.env.AGENT_GATE_URL;
    const status = await readBridgeStatus();
    if (status?.gatePort && status.gatePort > 0) {
        _cachedGatePort = status.gatePort;
        return `http://127.0.0.1:${status.gatePort}`;
    }
    return FALLBACK_BASE_URL;
}

/** 同步版：用缓存的端口拼 URL（用于无法 await 的路径，端口未知时兜底 9100） */
function baseUrlSync(): string {
    if (typeof process !== 'undefined' && process.env?.AGENT_GATE_URL) return process.env.AGENT_GATE_URL;
    if (_cachedGatePort && _cachedGatePort > 0) return `http://127.0.0.1:${_cachedGatePort}`;
    return FALLBACK_BASE_URL;
}

// AgentMoss HTTP 服务（承载 /console 策略控制台）地址。
// 与 gate 同由 bridge 动态分配端口（moss 从 9090 起），renderer 运行时查 bridge 拿 mossPort。
// 优先级：AGENT_MOSS_CONSOLE_URL > bridge mossPort > 兜底 9090
const FALLBACK_MOSS_PORT = 9090;

/** 缓存最近一次从 bridge 拿到的 moss 端口（供同步路径使用） */
let _cachedMossPort: number | null = null;

/** 根据当前 locale 追加 ?lang= 参数（英文传给 AgentMoss console i18n，非英文不传走默认中文） */
function consoleLangQuery(): string {
    return isZh() ? '' : '?lang=en';
}

/** 同步版：用缓存的 moss 端口拼 URL（端口未知时兜底 9090）；英文 locale 时追加 ?lang=en */
function mossConsoleUrlSync(): string {
    const lang = consoleLangQuery();
    // console 页面本身是公开的，/console/api 的 Bearer 由主进程注入器按
    // 「frame 是 /console 内部页面」补上；不再把 token 拼进 iframe URL。
    if (typeof process !== 'undefined' && process.env?.AGENT_MOSS_CONSOLE_URL) {
        return process.env.AGENT_MOSS_CONSOLE_URL.replace(/\/+$/, '') + '/console' + lang;
    }
    if (_cachedMossPort && _cachedMossPort > 0) return `http://127.0.0.1:${_cachedMossPort}/console${lang}`;
    return `http://127.0.0.1:${FALLBACK_MOSS_PORT}/console${lang}`;
}

// ── Theme & Locale Helpers ───────────────────────────────────────────────────

function getEffectiveTheme(): 'light' | 'dark' {
    return (document.documentElement.dataset.theme as 'light' | 'dark') || 'light';
}
function isDark(): boolean {
    return getEffectiveTheme() === 'dark';
}

let _locale: string | null = null; // null 表示未初始化，避免竞态条件
let _localePromise: Promise<string> | null = null;

async function getLocale(): Promise<string> {
    if (_locale) return _locale; // 已确定则直接返回
    if (_localePromise) return _localePromise;
    _localePromise = (async () => {
        // 优先使用主进程提供的 locale（最可靠）
        try {
            const api = (window as any).applicationAPI;
            if (api?.callMainWorld) {
                const loc = await api.callMainWorld('getLocale');
                if (loc) {
                    _locale = loc;
                    return loc;
                }
            }
        } catch {}

        // 回退到 settingAPI（application frame 自身未暴露，回退到顶层窗口）
        try {
            const s = (window as any).settingAPI ?? (window as any).top?.settingAPI;
            if (s) {
                const d = await s.loadSettingObject();
                const l = d?.locale;
                if (l && l !== 'auto') {
                    _locale = l;
                    return l;
                }
            }
        } catch {}

        // 最终 fallback：使用系统 locale，但优先匹配 zh
        const sysLocale = Intl.DateTimeFormat().resolvedOptions().locale;
        _locale = sysLocale.startsWith('zh') ? 'zh-CN' : 'en-US';
        return _locale;
    })();
    return _localePromise;
}

function isZh(): boolean {
    // 未初始化时，尝试从 DOM 或系统快速检测（同步）
    if (!_locale) {
        // 检查 document.documentElement.lang 或 navigator.language
        const docLang = document.documentElement.lang;
        if (docLang?.startsWith('zh')) {
            _locale = 'zh-CN';
        } else if (docLang?.startsWith('en')) {
            _locale = 'en-US';
        } else {
            // navigator.language 通常反映系统偏好
            const navLang = navigator.language;
            if (navLang?.startsWith('zh')) {
                _locale = 'zh-CN';
            } else {
                // 默认中文，而不是依赖 Intl（在某些平台上不稳定）
                _locale = 'zh-CN';
            }
        }
    }
    return _locale === 'zh-CN';
}

// ── i18n ─────────────────────────────────────────────────────────────────────

const T: Record<string, { zh: string; en: string }> = {
    tabDashboard: { zh: '实时状态', en: 'Dashboard' },
    tabConsole: { zh: '策略控制台', en: 'Policy Console' },
    tabConfig: { zh: '引擎配置', en: 'Engine Configuration' },
    consoleUnreachable: { zh: '策略控制台不可用', en: 'Policy console unreachable' },
    consoleUnreachableHint: {
        zh: '请确认安全分析引擎服务已启动（HTTP 服务）',
        en: 'Please ensure the security analysis engine service (HTTP) is running'
    },
    consoleRetry: { zh: '重新加载', en: 'Reload' },
    sectionMoss: { zh: '安全防护引擎', en: 'Security Protection Engine' },
    masterSwitch: { zh: '安全防护总开关', en: 'Protection Master Switch' },
    masterSwitchDesc: {
        zh: '关闭后所有安全审查能力停止工作，即使试验性功能已开启',
        en: 'When disabled, all security inspection capabilities stop working, even if experimental features are enabled'
    },
    llmTitle: { zh: 'LLM 深度分析', en: 'LLM Deep Analysis' },
    llmEnable: {
        zh: '启用 LLM 语义分析（会额外消耗 token）',
        en: 'Enable LLM Semantic Analysis (consumes extra tokens)'
    },
    llmModel: { zh: '分析模型', en: 'Analysis Model' },
    llmModelDefault: { zh: '默认模型', en: 'Default Model' },
    llmTimeout: { zh: '超时', en: 'Timeout' },
    llmTimeoutUnit: { zh: '秒', en: 's' },
    llmDisableConfirmTitle: { zh: '关闭 LLM 深度分析', en: 'Disable LLM Deep Analysis' },
    llmDisableConfirmMsg: {
        zh: '关闭 LLM 深度分析将重启安全分析服务以生效，可能短暂中断数秒。确认继续吗？',
        en: 'Disabling LLM deep analysis will restart the security analysis service to take effect, which may briefly interrupt for a few seconds. Continue?'
    },
    llmDisableConfirmBtn: { zh: '关闭并重启安全服务', en: 'Disable & Restart Service' },
    llmEnableConfirmTitle: { zh: '启用 LLM 深度分析', en: 'Enable LLM Deep Analysis' },
    llmEnableConfirmMsg: {
        zh: '启用 LLM 深度分析将重启安全分析服务以生效，可能短暂中断数秒。确认继续吗？',
        en: 'Enabling LLM deep analysis will restart the security analysis service to take effect, which may briefly interrupt for a few seconds. Continue?'
    },
    llmEnableConfirmBtn: { zh: '启用并重启安全服务', en: 'Enable & Restart Service' },
    llmApplyBtn: { zh: '重启安全服务', en: 'Restart Service' },
    llmApplyHint: {
        zh: '修改后需重启安全服务生效，可能短暂中断数秒。',
        en: 'Changes take effect after restarting the security service, which may briefly interrupt for a few seconds.'
    },
    llmApplyConfirmMsg: {
        zh: '保存模型与超时设置将重启安全分析服务以生效，可能短暂中断数秒。确认继续吗？',
        en: 'Saving model and timeout settings will restart the security analysis service to take effect, which may briefly interrupt for a few seconds. Continue?'
    },
    maliciousSkillTitle: { zh: '恶意技能检测', en: 'Malicious Skill Detection' },
    maliciousSkillEnable: {
        zh: '启用恶意技能检测',
        en: 'Enable malicious skill detection'
    },
    maliciousSkillDesc: {
        zh: '拦截后做 LLM 归因、会话结束弹窗提示、允许加入黑名单。关闭后不再产生新黑名单，已拉黑的技能仍被拦截。',
        en: 'LLM attribution after interception, end-of-session prompt, and blacklisting. When off, no new blacklist entries are created; already-blacklisted skills remain blocked.'
    },
    multiSessionTitle: { zh: '多 Session 分析', en: 'Multi-Session Analysis' },
    multiSessionEnable: {
        zh: '启用跨会话组合链分析',
        en: 'Enable cross-session combo-chain analysis'
    },
    multiSessionDesc: {
        zh: '跨会话关联 OpenDesk 历史动作，检测跨 session 组合攻击链（如 A 会话建监听、B 会话执行扫描）。纯规则/图分析，不调用 LLM、不产生额外 token 消耗。开启会增加每次分析数毫秒~几十毫秒的本地计算与内存占用。',
        en: 'Correlate OpenDesk historical actions across sessions to detect cross-session combo attack chains (e.g. session A opens a listener, session B runs a scan). Pure rule/graph analysis — no LLM calls, no extra token cost. Enabling adds a few to tens of milliseconds of local compute and memory per analysis.'
    },
    multiSessionEnableConfirmBtn: { zh: '开启并重启安全服务', en: 'Enable & Restart Service' },
    multiSessionDisableConfirmBtn: { zh: '关闭并重启安全服务', en: 'Disable & Restart Service' },
    historyRetentionTitle: { zh: '历史保留策略', en: 'History Retention' },
    historyArchiveEnable: { zh: '启用历史归档', en: 'Enable history archiving' },
    historyArchiveDesc: {
        zh: '关闭后历史全部保留、不做归档清理；开启后可设置何时开始归档、何时删除最旧的归档。',
        en: 'When off, all history is kept and never archived. When on, you can set when archiving starts and when the oldest archives are deleted.'
    },
    historyMaxRecords: { zh: '超过多少条开始归档', en: 'Start archiving after N records' },
    archiveMaxMb: { zh: '归档超过多少 MB 删除最旧', en: 'Delete oldest archives above N MB' },
    historyDbPath: { zh: '记录文件', en: 'Record file' },
    historyArchiveDir: { zh: '归档目录', en: 'Archive directory' },
    historyStatsLabel: { zh: '当前使用', en: 'Current usage' },
    historyStatsRecords: { zh: '条记录', en: 'records' },
    historyStatsMain: { zh: '主库', en: 'Main store' },
    historyStatsArchive: { zh: '归档', en: 'Archives' },
    historyStatsFiles: { zh: '个', en: 'files' },
    historyStatsUnavailable: {
        zh: '当前使用：暂不可用（服务未启动）',
        en: 'Current usage: unavailable (service not running)'
    },
    historySaveBtn: { zh: '保存并重启', en: 'Save & Restart' },
    historySaveConfirm: {
        zh: '修改历史保留策略会重启安全网关，是否继续？',
        en: 'Changing retention settings will restart the security gateway. Continue?'
    },
    securityTitle: { zh: '安全拦截策略', en: 'Security Interception Policy' },
    securityLevel: { zh: '拦截程度', en: 'Interception Level' },
    securityLevelLow: { zh: '低 — 仅弹窗提醒，不拦截', en: 'Low — Warning only, no interception' },
    securityLevelMedium: {
        zh: '中 — 高风险拦截，低风险提示 override（推荐）',
        en: 'Medium — Block high-risk, prompt override for others (Recommended)'
    },
    securityLevelHigh: { zh: '高 — 所有 deny 一律直接拦截', en: 'High — Block all deny decisions' },
    securityDescLow: {
        zh: '所有 deny 仅弹窗提醒，不会阻止命令执行。适用于宽松安全策略。',
        en: 'All denies only show warnings without blocking execution.'
    },
    securityDescMedium: {
        zh: '高风险(high/critical)直接拦截；低中风险拦截并提示 override 方式（推荐）。',
        en: 'High/critical risk operations are blocked; low/medium risk prompts override option (Recommended).'
    },
    securityDescHigh: {
        zh: '所有 deny 一律直接拦截，不提供 override。适用于严格安全环境。',
        en: 'All denies are blocked with no override option.'
    },
    confirm: { zh: '确认', en: 'Confirm' },
    cancel: { zh: '取消', en: 'Cancel' },
    sectionGate: { zh: '数据网关服务', en: 'Data Gateway Service' },
    labelMoss: { zh: '安全分析引擎', en: 'Analysis Engine' },
    labelGate: { zh: '安全网关服务（AgentGate）', en: 'Gateway Service (AgentGate)' },
    storageTitle: { zh: '数据存储', en: 'Data Storage' },
    storageSqlite: { zh: 'SQLite 数据库', en: 'SQLite Database' },
    storageJson: { zh: 'JSON 文件', en: 'JSON Files' },
    storageActive: { zh: '（当前）', en: '(Active)' },
    storageSwitchWarning: {
        zh: '切换存储类型将重启 AgentGate 服务，请确认路径正确。',
        en: 'Switching storage type will restart the AgentGate service. Please confirm the path is correct.'
    },
    storageSqliteUnavailable: {
        zh: 'SQLite 模块不可用，已自动切换为 JSON 文件存储。',
        en: 'SQLite module unavailable. Automatically switched to JSON file storage.'
    },
    dbPathLabel: { zh: '数据库路径', en: 'Database Path' },
    jsonPathLabel: { zh: '文件路径', en: 'File Path' },
    pathEdit: { zh: '修改', en: 'Edit' },
    pathApply: { zh: '确认生效', en: 'Apply' },
    pathConfirmMsg: {
        zh: '修改路径将重启 AgentGate 服务。请确认路径正确。',
        en: 'Changing the path will restart the AgentGate service. Please confirm the path is correct.'
    },
    statusTitle: { zh: '服务状态', en: 'Service Status' },
    statusRunning: { zh: '运行中', en: 'Running' },
    statusStopped: { zh: '已停止', en: 'Stopped' },
    statusChecking: { zh: '检测中...', en: 'Checking...' },
    statusStartFailed: { zh: '安全网关启动失败', en: 'Security Gateway Failed to Start' },
    dashboardLoading: { zh: '加载中...', en: 'Loading...' },
    dashboardLoadFailed: { zh: '实时状态加载失败', en: 'Dashboard failed to load' },
    dashboardUnreachable: {
        zh: '安全防护服务（AgentGate）未连接',
        en: 'Security protection service (AgentGate) unreachable'
    },
    masterSwitchOff: { zh: '安全防护总开关已关闭', en: 'Protection Master Switch Off' },
    masterSwitchOffHint: {
        zh: '请打开总开关以启用安全监控',
        en: 'Enable the master switch to activate security monitoring'
    },
    connecting: {
        zh: '正在连接安全防护服务（AgentGate）...',
        en: 'Connecting to security protection service (AgentGate)...'
    },
    floatingWindowTitle: { zh: '安全网关浮窗', en: 'Security Gateway Floating Window' },
    floatingWindowSwitch: { zh: '显示浮窗', en: 'Show Floating Window' },
    floatingWindowSwitchDesc: {
        zh: '在会话界面右上角显示半透明浮窗，实时显示拦截/放行记录',
        en: 'Show a semi-transparent floating window at the top-right corner to display interception records'
    },
    floatingWindowOpacity: { zh: '浮窗透明度', en: 'Floating Window Opacity' },
    floatingWindowOpacityDesc: {
        zh: '调整浮窗的透明度（0.3 为极透明，1.0 为不透明）',
        en: 'Adjust floating window transparency (0.3 = very transparent, 1.0 = opaque)'
    },
    resetFloatingWindow: { zh: '重置初始状态', en: 'Reset to Default' },
    prevPage: { zh: '上一页', en: 'Prev' },
    nextPage: { zh: '下一页', en: 'Next' },
    pageInfo: { zh: '第 {page} / {total} 页（共 {count} 条）', en: 'Page {page} / {total} ({count} records)' },
    perPage: { zh: '每页', en: 'Per page' },
    selectAll: { zh: '全选', en: 'Select All' },
    selectedCount: { zh: '已选 {count} 项', en: '{count} selected' },
    deleteRecord: { zh: '删除记录', en: 'Delete Records' },
    deleteSelected: { zh: '删除所选', en: 'Delete Selected' },
    deleteAll: { zh: '全部删除', en: 'Delete All' },
    confirmDeleteTitle: { zh: '确认删除记录', en: 'Confirm Delete' },
    confirmDeleteMsg: {
        zh: '将永久删除所选 <b>{count}</b> 条记录，此操作不可撤销。',
        en: 'This will permanently delete <b>{count}</b> selected record(s). This cannot be undone.'
    },
    confirmDeleteAllMsg: {
        zh: '将永久删除全部 <b>{count}</b> 条记录，此操作不可撤销。',
        en: 'This will permanently delete all <b>{count}</b> record(s). This cannot be undone.'
    },
    deleteSuccess: { zh: '已删除 {count} 条', en: 'Deleted {count} record(s)' },
    deleteFailed: { zh: '删除失败', en: 'Delete failed' },
    copyRecord: { zh: '复制记录', en: 'Copy Records' },
    resetColWidths: { zh: '重置列宽', en: 'Reset Column Widths' },
    resetColWidthsDone: { zh: '已恢复默认列宽', en: 'Column widths reset to default' },
    setColDefaults: { zh: '设为默认列宽', en: 'Set as Default' },
    setColDefaultsDone: { zh: '当前列宽已设为默认', en: 'Current column widths saved as default' },
    copySelected: { zh: '复制所选', en: 'Copy Selected' },
    copyCurrentPage: { zh: '复制当前页', en: 'Copy Current Page' },
    copyFormatTsv: { zh: 'TSV', en: 'TSV' },
    copyFormatJson: { zh: 'JSON', en: 'JSON' },
    copySuccess: { zh: '已复制 {count} 条', en: 'Copied {count} record(s)' },
    copySuccessPage: { zh: '已复制当前页 {count} 条', en: 'Copied {count} record(s) on this page' },
    copyFailed: { zh: '复制失败', en: 'Copy failed' },
    copyNoneSelected: { zh: '未选择记录', en: 'No records selected' },
    // 判定依据 / 详情抽屉（对齐 AgentMoss Python 看板）
    detail: { zh: '详情', en: 'Detail' },
    detailTitle: { zh: '工具调用详情', en: 'Tool Call Detail' },
    detailAction: { zh: '动作', en: 'Action' },
    detailContext: { zh: '上下文', en: 'Context' },
    detailRaw: { zh: '原始引擎响应', en: 'Raw engine response' },
    detailSource: { zh: '来源', en: 'Source' },
    detailConfidence: { zh: '置信度', en: 'Confidence' },
    detailActionType: { zh: '动作类型', en: 'Action Type' },
    detailActionDetail: { zh: '动作详情', en: 'Action Detail' },
    detailActionDesc: { zh: '动作描述', en: 'Action Desc' },
    detailUserPrompt: { zh: '用户 Prompt', en: 'User Prompt' },
    detailSessionCwd: { zh: '会话 CWD', en: 'Session CWD' },
    detailOs: { zh: '操作系统', en: 'OS' },
    detailL3Outcome: { zh: 'L3 结局', en: 'L3 Outcome' },
    detailAsyncL3: { zh: '异步 L3（仅审计）', en: 'Async L3 (audit only)' },
    detailAsyncTask: { zh: '异步任务', en: 'Async Task' },
    detailAsyncDecision: { zh: '异步判定', en: 'Async Decision' },
    detailAsyncOutcome: { zh: '异步 L3 结局', en: 'Async L3 Outcome' },
    detailAsyncRiskLevel: { zh: '异步风险等级', en: 'Async Risk Level' },
    detailAsyncRiskType: { zh: '异步风险类型', en: 'Async Risk Type' },
    detailAsyncReason: { zh: '异步原因', en: 'Async Reason' },
    detailAsyncDuration: { zh: '异步耗时', en: 'Async Duration' },
    detailAsyncCompletedAt: { zh: '异步完成时间', en: 'Async Completed At' },
    detailDegraded: { zh: 'L3 降级', en: 'Degraded' },
    detailStorageDegraded: { zh: '存储降级', en: 'Storage Degraded' },
    detailEvidence: { zh: '证据', en: 'Evidence' },
    detailLine: { zh: '行', en: 'Line' },
    detailColumn: { zh: '列', en: 'Column' },
    detailRule: { zh: '规则', en: 'Rule' },
    detailPattern: { zh: '模式', en: 'Pattern' },
    detailScanned: { zh: '已扫描字节', en: 'Scanned bytes' },
    detailTruncated: { zh: '已截断', en: 'Truncated' },
    detailAsk: { zh: '建议确认', en: 'Ask Recommended' },
    detailAskReason: { zh: '建议确认原因', en: 'Ask Reason' },
    detailCopyJson: { zh: '复制详情 JSON', en: 'Copy Detail JSON' },
    detailCopied: { zh: '详情 JSON 已复制', en: 'Detail JSON copied' },
    detailNoData: { zh: '（无）', en: '(none)' },
    srcWhitelist: { zh: '白名单', en: 'Whitelist' },
    srcPolicy: { zh: '客户策略', en: 'Policy' },
    srcDisabled: { zh: '已禁用', en: 'Disabled' },
    srcDegraded: { zh: '降级', en: 'Degraded' },
    asyncL3: { zh: '异步 L3', en: 'Async L3' },
    asyncPending: { zh: '分析中', en: 'pending' },
    latencyNoAsync: { zh: '未启用异步 L3', en: 'Async L3 not enabled' },
    latencyWithAsync: {
        zh: '含异步 L3（{count} 条）：{total}',
        en: 'With async L3 ({count}): {total}'
    },
    formalVerification: { zh: '形式化验证', en: 'Formal Verification' },
    degradedBadge: { zh: '降级', en: 'Degraded' },
    storageDegradedBadge: { zh: '存储降级', en: 'Storage degraded' },
    decision: { zh: '决策', en: 'Decision' },
    riskLabel: { zh: '风险', en: 'Risk' },
    typeLabel: { zh: '类型', en: 'Type' },
    layersLabel: { zh: '触发层', en: 'Layers' },
    sessionLabel: { zh: '会话', en: 'Session' },
    time: { zh: '时间', en: 'Time' },
    tool: { zh: '工具', en: 'Tool' },
    command: { zh: '命令', en: 'Command' },
    cwd: { zh: 'CWD', en: 'CWD' },
    reason: { zh: '原因', en: 'Reason' },
    close: { zh: '关闭', en: 'Close' }
};

function tr(key: string): string {
    const entry = T[key];
    return entry ? (isZh() ? entry.zh : entry.en) : key;
}

// ── CSS ──────────────────────────────────────────────────────────────────────

const STYLE = `
:where(button, input, select, textarea, option, optgroup) { font-family: inherit; }
:host {
    display: block; width: 100%; height: 100%; overflow: hidden;
    /* 应用壳同步主题；页面底色使用与设置内容区相同的主题变量。 */
    --ag-bg: var(--od-bg);
    --ag-card-bg: #FFFFFF;
    --ag-modal-bg: #FFFFFF;
    --ag-card-border: #E7E5E2;
    --ag-text: #1C1917;
    --ag-text-secondary: #4A4642;
    --ag-text-tertiary: #8A8580;
    --ag-text-heading: #1C1917;
    --ag-accent: #DF4436;
    --ag-accent-hover: #C83A2D;
    /* 危险色与主色分层：改前 --ag-red 与 --ag-accent 同值，
       Deny 徽标 / 危险按钮 / 删除确认与主按钮一个色，"
危险"信号被稀释。
       与设置面板一致（--sp-color-primary: #DF4436 / danger: #ef4444），取更深的告警红。 */
    --ag-red: #C9332A;
    --ag-green: #1F9D66;
    --ag-orange: #B87503;
    --ag-input-bg: #FFFFFF;
    --ag-input-border: #E7E5E2;
    --ag-input-focus-ring: rgba(223,68,54,.22);
    --ag-divider: #EFEEEA;
    /* 统一字号体系 */
    --fs-2xs: 9px; --fs-xs: 10px; --fs-sm: 11px; --fs-md: 12px;
    --fs-base: 13px; --fs-lg: 14px; --fs-xl: 16px;
    --icon-xs: 8px; --icon-sm: 10px; --icon-md: 12px; --icon-lg: 13px;
    --ag-code-bg: rgba(0,0,0,.04);
    --ag-danger-bg: rgba(223,68,54,.06);
    --ag-danger-border: rgba(223,68,54,.18);
    --ag-tab-active-border: #DF4436;
    --ag-tab-inactive: #8A8580;
    --ag-status-dot-running: #1F9D66;
    --ag-status-dot-stopped: #8A8580;
    --ag-badge-deny-bg: rgba(201,51,42,.10);
    --ag-badge-allow-bg: rgba(31,157,102,.10);
    /* 徽标/提示条的淡底：与各自的实色同一色系、同一个明度层级。
       这些位置原先硬编码旧 iOS 色的 rgba（52,199,89 / 255,149,0 / 255,59,48），
       文字色换成深一档的新绿新橙后，淡底仍是旧的亮色系，配在一起偏了一档。 */
    --ag-green-soft: rgba(31,157,102,.10);
    --ag-green-soft-border: rgba(31,157,102,.22);
    --ag-orange-soft: rgba(184,117,3,.10);
    --ag-orange-soft-border: rgba(184,117,3,.24);
    --ag-red-soft: rgba(201,51,42,.09);
    --ag-red-soft-border: rgba(201,51,42,.22);
    /* Dashboard 变量（Shadow DOM 内 :root 失效，由 :host 提供） */
    --red: #DF4436;
    --orange: #B87503;
    --yellow: #D9A23A;
    --green: #1F9D66;
    --muted: #8A8580;
    --card-bg: var(--ag-card-bg);
    --border: var(--ag-card-border);
    color-scheme: light;
    background: var(--ag-bg);
    color: var(--ag-text);
    font-family: var(--font-sans);
    -webkit-font-smoothing: antialiased;
}
:host([data-theme="dark"]) {
    /* 深色一套同样取设置面板的配色（见 settingpanel.js 的 html[data-theme='dark']）：
       主色 E8563F、正文 EFEDEA / D5D1CB、底色与卡片按深色层级重排。
       此前这里是 iOS 蓝 + 近黑，亮色改成品牌红后两套就错位了——
       同一个类在亮色下是红底红边，深色下文字色仍取 --ag-accent(蓝)，
       出现「红底蓝字」。 */
    --ag-card-bg: #2A2826;
    --ag-modal-bg: #2A2826;
    --ag-card-border: #3B3835;
    --ag-text: #EFEDEA;
    --ag-text-secondary: #D5D1CB;
    --ag-text-tertiary: #8A8580;
    --ag-text-heading: #EFEDEA;
    --ag-accent: #E8563F;
    --ag-accent-hover: #D93826;
    /* 危险色与主色分层，深色下取更亮一档的红 */
    --ag-red: #F4705C;
    --ag-green: #4FBE8B;
    --ag-orange: #D9A23A;
    --ag-input-bg: rgba(255,255,255,.06);
    --ag-input-border: var(--ag-card-border);
    --ag-input-focus-ring: rgba(232,86,63,.32);
    --ag-divider: #33302D;
    --ag-code-bg: rgba(255,255,255,.06);
    --ag-danger-bg: rgba(244,112,92,.12);
    --ag-danger-border: rgba(244,112,92,.26);
    --ag-tab-active-border: #E8563F;
    --ag-tab-inactive: #8A8580;
    --ag-status-dot-running: #4FBE8B;
    --ag-status-dot-stopped: #8A8580;
    --ag-badge-deny-bg: rgba(244,112,92,.18);
    --ag-badge-allow-bg: rgba(79,190,139,.18);
    --ag-green-soft: rgba(79,190,139,.14);
    --ag-green-soft-border: rgba(79,190,139,.28);
    --ag-orange-soft: rgba(217,162,58,.14);
    --ag-orange-soft-border: rgba(217,162,58,.28);
    --ag-red-soft: rgba(244,112,92,.14);
    --ag-red-soft-border: rgba(244,112,92,.28);
    /* Dashboard 变量（深色模式） */
    --red: #F4705C;
    --orange: #D9A23A;
    --yellow: #C9A227;
    --green: #4FBE8B;
    --muted: #8A8580;
    color-scheme: dark;
}
*, *::before, *::after { box-sizing: border-box; }

/* Layout */
.ag-wrap { display: flex; flex-direction: column; height: 100%; }
.ag-tabs {
    display: flex; align-items: flex-end;
    border-bottom: 1px solid var(--ag-divider);
    padding: 8px 22px 0;
    background: transparent;
}
.ag-tab {
    padding: 8px 16px 7px; font-size: var(--fs-base); font-weight: 500;
    cursor: pointer; border-bottom: 2px solid transparent;
    user-select: none; color: var(--ag-tab-inactive); transition: color .2s;
}
.ag-tab:hover { color: var(--ag-text); }
.ag-tab.active { color: var(--ag-accent); border-bottom-color: var(--ag-tab-active-border); }
.ag-panel {
    flex: 1; overflow: auto; padding: 16px 22px;
    scrollbar-width: thin;
    scrollbar-color: color-mix(in srgb, var(--ag-text) 22%, transparent) transparent;
}
.ag-panel.hidden { display: none; }
/* 策略控制台页的滚动由自身 iframe 管理。 */
#ag-console { overflow: hidden; padding: 0; }

/* Cards & Sections */
.ag-card {
    background: var(--ag-card-bg);
    border-radius: 12px; border: 1px solid var(--ag-card-border);
    padding: 14px; margin-bottom: 16px;
}
.ag-section-title {
    font-size: var(--fs-base); font-weight: 600; color: var(--ag-text-heading);
    margin: 0 0 14px; display: flex; align-items: center; gap: 8px;
}
/* 与 .sp-section-title 一致：标题不加左侧色条装饰。
   原来这里有一条 3px 主色竖线，嵌在设置面板里与相邻页签的标题形态不同。 */
.ag-section-desc { font-size: var(--fs-md); color: var(--ag-text-secondary); line-height: 1.5; margin: 0 0 14px; }
.ag-form-row { margin-bottom: 14px; }
.ag-form-row:last-child { margin-bottom: 0; }
.ag-label { display: block; font-size: var(--fs-md); font-weight: 500; color: var(--ag-text-secondary); margin-bottom: 6px; }
.ag-row-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }

/* Inputs & Selects */
.ag-form-row .od-dropdown { --od-dropdown-control-bg: var(--ag-input-bg); --od-dropdown-border: var(--ag-input-border); }
.ag-input, .ag-select {
    width: 100%; padding: 8px 10px; font-size: var(--fs-base);
    border: 1px solid var(--ag-input-border); border-radius: 8px;
    background: var(--ag-input-bg); color: var(--ag-text);
    outline: none; transition: border-color .2s, box-shadow .2s;
    -webkit-appearance: none;
}
.ag-input:focus, .ag-select:focus { border-color: var(--ag-accent); box-shadow: 0 0 0 3px var(--ag-input-focus-ring); }
.ag-input::placeholder { color: var(--ag-text-tertiary); }

/* Range Slider */
.ag-range {
    -webkit-appearance: none; appearance: none;
    width: 100%; height: 6px; border-radius: 3px;
    background: var(--ag-input-border); outline: none; cursor: pointer;
}
:host([data-theme="dark"]) .ag-range { background: #48484a; }
.ag-range::-webkit-slider-thumb {
    -webkit-appearance: none; appearance: none;
    width: 18px; height: 18px; border-radius: 50%;
    background: var(--ag-accent); cursor: pointer;
    box-shadow: 0 1px 4px rgba(0,0,0,.15);
}

/* Toggle Switch */
.ag-toggle {
    position: relative; width: 42px; height: 24px;
    border-radius: 12px; border: none; background: #d1d5db;
    cursor: pointer; transition: background .22s ease; padding: 0; flex-shrink: 0;
}
:host([data-theme="dark"]) .ag-toggle { background: #48484a; }
.ag-toggle.on { background: var(--ag-accent); }
:host([data-theme="dark"]) .ag-toggle.on { background: #C94C40; }
.ag-toggle-knob {
    position: absolute; top: 2px; left: 2px; width: 20px; height: 20px;
    border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.15);
    transition: transform .22s ease;
}
.ag-toggle.on .ag-toggle-knob { transform: translateX(18px); }
.ag-toggle-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.ag-toggle-row-label { font-size: var(--fs-base); font-weight: 500; color: var(--ag-text); }

/* Buttons */
.ag-btn {
    display: inline-flex; align-items: center; justify-content: center;
    padding: 6px 14px; font-size: var(--fs-md); font-weight: 500;
    border-radius: 8px; cursor: pointer; transition: all .2s; border: none; gap: 6px;
}
.ag-btn-primary { background: var(--ag-accent); color: #fff; }
.ag-btn-primary:hover { background: var(--ag-accent-hover); }
.ag-btn-ghost { background: transparent; color: var(--ag-accent); border: 1px solid var(--ag-accent); }
.ag-btn-ghost:hover { background: rgba(223,68,54,.06); }
.ag-btn-danger { background: transparent; color: var(--ag-red); border: 1px solid var(--ag-red); }
.ag-btn-danger:hover { background: var(--ag-danger-bg); }
.ag-btn-muted { background: transparent; color: var(--ag-text-secondary); }
.ag-btn-muted:hover { background: rgba(0,0,0,.04); }
.ag-btn-sm { padding: 4px 10px; font-size: var(--fs-sm); border-radius: 6px; }

.ag-badge {
    display: inline-block; min-width: 48px; text-align: center;
    padding: 2px 6px; border-radius: 8px; font-size: var(--fs-xs); font-weight: 600;
}
.ag-badge-deny { background: var(--ag-badge-deny-bg); color: var(--ag-red); }
.ag-badge-allow { background: var(--ag-badge-allow-bg); color: var(--ag-green); }

/* Status */
/* 状态行用 grid 共享列宽：左右两行的「标签 / 状态点 / 运行中 / 地址」各自上下对齐，
   列宽按最长的标签自适应（中英文都不用写死像素） */
.ag-status-grid {
    display: grid;
    grid-template-columns: max-content max-content max-content 1fr;
    row-gap: 4px;
    align-items: center;
    font-size: var(--fs-base);
    color: var(--ag-text-secondary);
}
.ag-status-row { display: contents; }
.ag-status-label { min-width: 90px; flex-shrink: 0; white-space: nowrap; }
.ag-status-dot {
    display: inline-block; width: 6px; height: 6px; border-radius: 50%;
    margin-right: 6px;
}
.ag-status-dot-running { background: var(--ag-status-dot-running); }
.ag-status-dot-stopped { background: var(--ag-status-dot-stopped); }
.ag-divider { border: none; border-top: 1px solid var(--ag-divider); margin: 20px 0; }

/* Highlight row animation */
.ag-highlight-row {
    background: rgba(223,68,54,.10) !important;
    border-left: 3px solid #DF4436 !important;
    transition: background 0.3s ease;
}
:host([data-theme="dark"]) .ag-highlight-row {
    background: rgba(232,86,63,.20) !important;
    border-left: 3px solid #E8563F !important;
}
@keyframes ag-highlight-pulse {
    0%   { background: rgba(223,68,54,.18) !important; }
    20%  { background: rgba(223,68,54,.12) !important; }
    100% { background: rgba(223,68,54,.06) !important; }
}
@keyframes ag-highlight-pulse-dark {
    0%   { background: rgba(232,86,63,.26) !important; }
    20%  { background: rgba(232,86,63,.17) !important; }
    100% { background: rgba(232,86,63,.10) !important; }
}

/* Pagination */
.ag-pagination {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 14px;
    font-size: var(--fs-md);
    color: var(--ag-text);
    background: rgba(255,255,255,.88);
    border: 1px solid rgba(0,0,0,.10);
    border-radius: 12px;
    margin-top: 8px;
}
.ag-pagination .page-nav {
    display: flex;
    align-items: center;
    gap: 8px;
}
.ag-pagination .page-nav button {
    padding: 4px 12px;
    border-radius: 6px;
    border: 1px solid rgba(0,0,0,.14);
    background: rgba(255,255,255,.9);
    color: var(--ag-text);
    font-size: var(--fs-md);
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
}
.ag-pagination .page-nav button:hover:not(:disabled) {
    background: var(--ag-accent);
    color: #fff;
    border-color: var(--ag-accent);
}
.ag-pagination .page-nav button:disabled {
    opacity: 0.35;
    cursor: default;
}
.ag-pagination .page-info {
    font-weight: 600;
    color: var(--ag-text);
}
.ag-pagination .page-size-group {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 4px;
}
.ag-pagination .od-dropdown {
    width: auto;
    --od-dropdown-compact-height: 27px;
    --od-dropdown-font: var(--fs-md) / 1.5 var(--font-sans);
    /* 与安全中心主题变量对齐，避免内嵌 dashboard 的 :root 变量在 shadow root 内取不到 */
    --od-dropdown-control-bg: var(--ag-card-bg, #fff);
    --od-dropdown-surface: var(--ag-card-bg, #fff);
    --od-dropdown-text: var(--ag-text);
    --od-dropdown-muted: var(--ag-text-secondary);
    --od-dropdown-border: var(--ag-input-border);
    --od-dropdown-active: var(--ag-code-bg);
    --od-dropdown-accent: var(--ag-accent);
}
/* 内嵌 AgentGate dashboard 自带 .ag-pagination button:hover { color:#fff }，
   会把下拉按钮里的数字变成白色；这里用更高优先级覆盖成可见文字色/边框高亮。 */
.ag-pagination .od-dropdown .od-dropdown-control {
    min-width: 68px;
    padding: 0 var(--od-dropdown-padding) !important;
    border: 1px solid var(--od-dropdown-border) !important;
    border-radius: var(--od-dropdown-radius) !important;
    background: var(--od-dropdown-control-bg) !important;
    color: var(--od-dropdown-text) !important;
    font: var(--od-dropdown-font) !important;
    white-space: nowrap;
}
.ag-pagination .od-dropdown .od-dropdown-control:hover,
.ag-pagination .od-dropdown .od-dropdown-control[aria-expanded='true'] {
    color: var(--od-dropdown-text) !important;
    background: var(--od-dropdown-control-bg) !important;
    border-color: var(--od-dropdown-accent) !important;
}
/* 选项同样会被 AgentGate dashboard 的 .ag-pagination button / button:hover
   全局规则命中（内嵌 HTML 的样式在 shadow root 里生效），这里统一还原下拉样式；
   同时禁止数字被勾选标记挤成两行。 */
.ag-pagination .od-dropdown .od-dropdown-option {
    padding: 5px var(--od-dropdown-padding) !important;
    border: 0 !important;
    border-radius: calc(var(--od-dropdown-radius) - 3px) !important;
    background: transparent !important;
    color: var(--od-dropdown-text) !important;
    font: var(--od-dropdown-font) !important;
    cursor: pointer !important;
    white-space: nowrap !important;
    overflow-wrap: normal !important;
}
.ag-pagination .od-dropdown .od-dropdown-option:not(:disabled):hover,
.ag-pagination .od-dropdown .od-dropdown-option[data-active],
.ag-pagination .od-dropdown .od-dropdown-option[aria-selected='true'] {
    background: var(--od-dropdown-active) !important;
    color: var(--od-dropdown-text) !important;
    border-color: transparent !important;
}
`;

// ── Dashboard Modern Theme Injection ─────────────────────────────────────────

const DASH_LIGHT = `
/* Dashboard Modern Theme - Light */
.ag-dash-panel {
    background: transparent !important;
    padding: 0 !important;
}
.ag-dash-panel > * {
    animation: dashFadeIn .3s ease;
}
@keyframes dashFadeIn {
    from { opacity: 0; transform: translateY(8px); }
    to { opacity: 1; transform: translateY(0); }
}

/* Header */
.ag-dash-panel .dashboard-header,
.ag-dash-panel > div:first-child {
    background: var(--ag-card-bg) !important;
    border-radius: 14px !important;
    border: 1px solid var(--ag-card-border) !important;
    padding: 16px 20px !important;
    margin-bottom: 16px !important;
    box-shadow: 0 2px 8px rgba(0,0,0,.04) !important;
    display: flex !important;
    align-items: center !important;
    justify-content: space-between !important;
}
.ag-dash-panel .dashboard-header h1,
.ag-dash-panel .dashboard-header .title,
.ag-dash-panel > div:first-child h1,
.ag-dash-panel > div:first-child .title {
    font-size: 18px !important;
    font-weight: 600 !important;
    color: var(--ag-text-heading) !important;
    margin: 0 !important;
    display: flex !important;
    align-items: center !important;
    gap: 8px !important;
}
.ag-dash-panel .dashboard-header h1::before,
.ag-dash-panel .dashboard-header .title::before {
    content: '' !important;
    display: block !important;
    width: 4px !important;
    height: 18px !important;
    background: var(--ag-accent) !important;
    border-radius: 2px !important;
}
.ag-dash-panel .clock,
.ag-dash-panel #clock {
    font-size: var(--fs-base) !important;
    color: var(--ag-text-tertiary) !important;
    font-variant-numeric: tabular-nums !important;
}

/* Stats Cards */
.ag-dash-panel .stats-row,
.ag-dash-panel .stats,
.ag-dash-panel > div:nth-child(2) {
    display: grid !important;
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)) !important;
    gap: 12px !important;
    margin-bottom: 16px !important;
}
.ag-dash-panel .stat-card,
.ag-dash-panel .stat,
.ag-dash-panel [class*="stat"] {
    background: var(--ag-card-bg) !important;
    border-radius: 12px !important;
    border: 1px solid var(--ag-card-border) !important;
    padding: 14px 16px !important;
    box-shadow: 0 2px 8px rgba(0,0,0,.04) !important;
    transition: transform .2s, box-shadow .2s !important;
}
.ag-dash-panel .stat-card:hover,
.ag-dash-panel .stat:hover {
    transform: translateY(-2px) !important;
    box-shadow: 0 4px 12px rgba(0,0,0,.08) !important;
}
.ag-dash-panel .stat-label,
.ag-dash-panel .stat-card .label {
    font-size: var(--fs-sm) !important;
    font-weight: 500 !important;
    color: var(--ag-text-secondary) !important;
    text-transform: uppercase !important;
    letter-spacing: .5px !important;
    margin-bottom: 6px !important;
}
.ag-dash-panel .stat-value,
.ag-dash-panel .stat-card .value {
    font-size: 28px !important;
    font-weight: 700 !important;
    color: var(--ag-text-heading) !important;
    font-variant-numeric: tabular-nums !important;
    line-height: 1 !important;
}
.ag-dash-panel .stat-value.allow,
.ag-dash-panel .stat-card .value.allow { color: var(--ag-green) !important; }
.ag-dash-panel .stat-value.deny,
.ag-dash-panel .stat-card .value.deny { color: var(--ag-red) !important; }
.ag-dash-panel .stat-value.latency,
.ag-dash-panel .stat-card .value.latency { font-size: 22px !important; }

/* Risk Bar */
.ag-dash-panel .risk-bar,
.ag-dash-panel [id="risk-bar"],
.ag-dash-panel .risk-segment {
    height: 6px !important;
    border-radius: 3px !important;
    overflow: hidden !important;
    margin-bottom: 10px !important;
    background: var(--ag-divider) !important;
}
.ag-dash-panel .risk-bar > div,
.ag-dash-panel [id="risk-bar"] > div {
    height: 100% !important;
    transition: width .3s ease !important;
}
.ag-dash-panel .risk-legend,
.ag-dash-panel [id="risk-legend"] {
    display: flex !important;
    flex-wrap: wrap !important;
    gap: 12px !important;
    font-size: var(--fs-sm) !important;
    color: var(--ag-text-secondary) !important;
}
.ag-dash-panel .risk-dot {
    display: inline-block !important;
    width: 6px !important;
    height: 6px !important;
    border-radius: 50% !important;
    margin-right: 4px !important;
    vertical-align: middle !important;
}

/* Tabs */
.ag-dash-panel .tabs,
.ag-dash-panel .tab-bar {
    display: flex !important;
    gap: 4px !important;
    border-bottom: 1px solid var(--ag-divider) !important;
    padding-bottom: 0 !important;
    margin-bottom: 16px !important;
}
.ag-dash-panel .tab {
    padding: 8px 16px !important;
    font-size: var(--fs-base) !important;
    font-weight: 500 !important;
    color: var(--ag-tab-inactive) !important;
    cursor: pointer !important;
    border-bottom: 2px solid transparent !important;
    margin-bottom: -1px !important;
    transition: color .2s !important;
    user-select: none !important;
    background: none !important;
    border-top: none !important;
    border-left: none !important;
    border-right: none !important;
    border-radius: 0 !important;
}
.ag-dash-panel .tab:hover { color: var(--ag-text) !important; }
/* OpenDesk 运行 AgentGate V1（dist/v1/cli.js）：会话日志由 V3 coordinator 采集，
   V1 不产生 sessionlog；隐藏随共享看板 HTML 带过来的 Data Flow 页签/面板，
   避免用户点进去看到空白（V1 的 sessionlog 只读接口无数据）。 */
.ag-dash-panel .tab[data-panel="flow"],
.ag-dash-panel #flow-panel {
    display: none !important;
}
.ag-dash-panel .tab.active {
    color: var(--ag-accent) !important;
    border-bottom-color: var(--ag-tab-active-border) !important;
}

/* Tables */
.ag-dash-panel table {
    width: 100% !important;
    border-collapse: collapse !important;
    font-size: var(--fs-md) !important;
    background: var(--ag-card-bg) !important;
    border-radius: 12px !important;
    border: 1px solid var(--ag-card-border) !important;
    overflow: hidden !important;
    box-shadow: 0 2px 8px rgba(0,0,0,.04) !important;
}
.ag-dash-panel thead { background: transparent !important; }
.ag-dash-panel th {
    padding: 12px 14px !important;
    text-align: left !important;
    font-size: var(--fs-sm) !important;
    font-weight: 600 !important;
    color: var(--ag-text-secondary) !important;
    text-transform: uppercase !important;
    letter-spacing: .5px !important;
    border-bottom: 1px solid var(--ag-divider) !important;
    background: transparent !important;
}
.ag-dash-panel td {
    padding: 10px 14px !important;
    color: var(--ag-text) !important;
    border-bottom: 1px solid var(--ag-divider) !important;
    vertical-align: middle !important;
}
.ag-dash-panel tbody tr:last-child td { border-bottom: none !important; }
.ag-dash-panel tbody tr {
    transition: background .15s !important;
}
.ag-dash-panel tbody tr:hover {
    background: rgba(223,68,54,.04) !important;
}
.ag-dash-panel code {
    background: var(--ag-code-bg) !important;
    padding: 2px 6px !important;
    border-radius: 4px !important;
    font-family: 'SF Mono', 'JetBrains Mono', monospace !important;
    font-size: var(--fs-sm) !important;
    color: var(--ag-text) !important;
}

/* Badges */
.ag-dash-panel .badge,
.ag-dash-panel [class*="badge"] {
    display: inline-flex !important;
    align-items: center !important;
    padding: 2px 8px !important;
    border-radius: 6px !important;
    font-size: var(--fs-xs) !important;
    font-weight: 600 !important;
    text-transform: uppercase !important;
    letter-spacing: .3px !important;
}
.ag-dash-panel .badge-allow,
.ag-dash-panel [class*="badge-allow"] {
    background: var(--ag-badge-allow-bg) !important;
    color: var(--ag-green) !important;
}
.ag-dash-panel .badge-deny,
.ag-dash-panel [class*="badge-deny"] {
    background: var(--ag-badge-deny-bg) !important;
    color: var(--ag-red) !important;
}

/* Scrollbar */
.ag-dash-panel ::-webkit-scrollbar { width: 6px; height: 6px; }
.ag-dash-panel ::-webkit-scrollbar-track { background: transparent; }
.ag-dash-panel ::-webkit-scrollbar-thumb { background: rgba(0,0,0,.12); border-radius: 3px; }
.ag-dash-panel ::-webkit-scrollbar-thumb:hover { background: rgba(0,0,0,.2); }

/* Recent Calls — 控制条 + 勾选框列 + 列宽拖动 + toast */
.ag-dash-panel .ag-calls-bar {
    display: flex; align-items: center; gap: 10px;
    padding: 8px 14px; font-size: var(--fs-md);
    background: var(--ag-card-bg); border: 1px solid var(--ag-card-border);
    border-radius: 10px; margin-bottom: 8px;
}
.ag-dash-panel .ag-calls-bar .ag-selected-count { color: var(--ag-text-secondary); }
.ag-dash-panel .ag-th-check input[type='checkbox'], .ag-dash-panel .ag-check-cell input[type='checkbox'] { cursor: pointer; margin: 0; }
.ag-dash-panel .ag-toolbar-spacer { flex: 1; }
/* tabs 行内的入口按钮组（删除记录/复制记录）：容器 margin-left:auto 推到行末右对齐成组 */
.ag-dash-panel .ag-tab-actions {
    margin-left: auto; align-self: center; margin-bottom: 4px;
    display: inline-flex; align-items: center; gap: 8px;
}
.ag-dash-panel .ag-tab-actions .ag-tab-action { margin-left: 0; }
/* 「复制记录」入口（与删除记录挨着）保留显示 —— OpenDesk 自己的多选复制入口。 */
/* AgentGate 0.9.19 dashboard **自带**的复制入口（#enter-copy 文本即 "Copy Records"）
   与复制工具栏（#copy-bar）：OpenDesk 已有自己的多选复制工具栏，隐藏避免两个入口并存。 */
.ag-dash-panel #enter-copy { display: none !important; }
.ag-dash-panel #copy-bar { display: none !important; }
/* 复制格式切换器（TSV/JSON segmented control）+ 工具栏内 delete/copy 按钮组 */
.ag-dash-panel .ag-copy-fmt { display: inline-flex; border: 1px solid var(--ag-input-border); border-radius: 6px; overflow: hidden; }
.ag-dash-panel .ag-fmt-btn { padding: 4px 12px; font-size: var(--fs-md); border: none; background: transparent; color: var(--ag-text-secondary); cursor: pointer; transition: all .15s; }
.ag-dash-panel .ag-fmt-btn.active { background: var(--ag-accent); color: #fff; }
.ag-dash-panel .ag-bar-group { display: inline-flex; align-items: center; gap: 8px; }
.ag-dash-panel .ag-btn-danger, .ag-dash-panel .ag-btn-ghost {
    padding: 5px 12px; border-radius: 6px; font-size: var(--fs-md); cursor: pointer; transition: all .15s;
}
.ag-dash-panel .ag-btn-danger {
    border: 1px solid var(--ag-danger-border); background: var(--ag-danger-bg); color: var(--ag-red);
}
.ag-dash-panel .ag-btn-danger:not(:disabled):hover { background: var(--ag-red); color: #fff; border-color: var(--ag-red); }
.ag-dash-panel .ag-btn-danger:disabled { opacity: 0.4; cursor: default; }
.ag-dash-panel .ag-btn-ghost { border: 1px solid var(--ag-input-border); background: transparent; color: var(--ag-text-secondary); }
.ag-dash-panel .ag-btn-ghost:hover { background: var(--ag-code-bg); color: var(--ag-text); }
.ag-dash-panel .ag-th-check, .ag-dash-panel .ag-check-cell { width: 48px !important; min-width: 48px !important; text-align: center !important; }
.ag-dash-panel .ag-row-check { cursor: pointer; }

/* 列宽：table-layout:fixed，默认宽度足够显示典型内容，超宽可横向滚动。
   ⚠️ 列序以 **AgentGate 0.9.34** 的 dashboard 为准（共 13 列，含详情）：
   复选框 | Time | Agent | Session | Tool | Command | Decision | Risk | Async L3 | Latency | Reason | Detail | Action
   nth-child 必须随列序同步，否则 table-layout:fixed 下所有列宽度整体错位
   （表头与内容对不上）。 */
/* ⚠️ 必须是 max-content 而不是 auto：table 的 width:auto 会**撑满容器**，
   配合 table-layout:fixed 时拖宽一列会把其他列压缩回容器宽度（"总宽被锁死、
   其他列跟着变"）；max-content 让表格宽度 = 列宽总和，超容器时横向滚动。 */
.ag-dash-panel #calls-panel table { table-layout: fixed; width: max-content; min-width: 1997px; } /* 列宽总和：默认就比面板宽，横向滚动条常显 */
/* 横向滚动条**常显**：WSLg/Electron 的 overlay 滚动条在不操作时隐藏，用户会以为
   表格右侧被裁掉、够不到最右列（拖宽后尤其明显）。这里用自定义样式强制可见。 */
.ag-dash-panel #calls-panel .table-wrap { overflow-x: auto; }
.ag-dash-panel #calls-panel .table-wrap::-webkit-scrollbar { height: 10px; }
.ag-dash-panel #calls-panel .table-wrap::-webkit-scrollbar-thumb { background: rgba(0,0,0,.28); border-radius: 5px; }
.ag-dash-panel #calls-panel .table-wrap::-webkit-scrollbar-thumb:hover { background: rgba(0,0,0,.45); }
.ag-dash-panel #calls-panel .table-wrap::-webkit-scrollbar-track { background: transparent; }
.ag-dash-panel #calls-panel thead th { position: relative; overflow: visible; white-space: nowrap; }
.ag-dash-panel #calls-panel td { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 默认列宽（据 db 实际内容：command avg93/p90 145、reason avg36/p90 66/max 227）：
   勾选框48 / Time 123 / Agent 94 / Session 162 / Tool 178 / Command 425 /
   Decision 76 / Risk 70 / Async L3 96 / Latency 140 / Reason 402 / Detail 66 / Action 117 */
.ag-dash-panel #calls-panel thead th:nth-child(1), .ag-dash-panel #calls-panel td:nth-child(1) { width: 48px; }
.ag-dash-panel #calls-panel thead th:nth-child(2), .ag-dash-panel #calls-panel td:nth-child(2) { width: 123px; }
.ag-dash-panel #calls-panel thead th:nth-child(3), .ag-dash-panel #calls-panel td:nth-child(3) { width: 94px; }
.ag-dash-panel #calls-panel thead th:nth-child(4), .ag-dash-panel #calls-panel td:nth-child(4) { width: 162px; }
.ag-dash-panel #calls-panel thead th:nth-child(5), .ag-dash-panel #calls-panel td:nth-child(5) { width: 178px; }
.ag-dash-panel #calls-panel thead th:nth-child(6), .ag-dash-panel #calls-panel td:nth-child(6) { width: 425px; }
.ag-dash-panel #calls-panel thead th:nth-child(7), .ag-dash-panel #calls-panel td:nth-child(7) { width: 76px; }
.ag-dash-panel #calls-panel thead th:nth-child(8), .ag-dash-panel #calls-panel td:nth-child(8) { width: 70px; }
.ag-dash-panel #calls-panel thead th:nth-child(9), .ag-dash-panel #calls-panel td:nth-child(9) { width: 96px; }
.ag-dash-panel #calls-panel thead th:nth-child(10), .ag-dash-panel #calls-panel td:nth-child(10) { width: 140px; }
.ag-dash-panel #calls-panel thead th:nth-child(11), .ag-dash-panel #calls-panel td:nth-child(11) { width: 402px; }
.ag-dash-panel #calls-panel thead th:nth-child(12), .ag-dash-panel #calls-panel td:nth-child(12) { width: 66px; }
.ag-dash-panel #calls-panel thead th:nth-child(13), .ag-dash-panel #calls-panel td:nth-child(13) { width: 117px; }
/* 组合式攻击链：行内按钮 + 弹窗 + 性质表达式 + 图例 */
.ag-dash-panel .ag-chain-btn { padding:2px 8px; border-radius:5px; border:1px solid var(--ag-accent); background:transparent; color:var(--ag-accent); font-size:11px; font-weight:600; cursor:pointer; white-space:nowrap; }
.ag-dash-panel .ag-chain-btn:hover { background:var(--ag-accent); color:#fff; }
.ag-dash-panel .ag-chain-modal { position:fixed; inset:0; display:none; align-items:center; justify-content:center; z-index:1000; }
.ag-dash-panel .ag-chain-modal.show { display:flex; }
.ag-dash-panel .ag-chain-backdrop { position:absolute; inset:0; background:rgba(0,0,0,.35); }
.ag-dash-panel .ag-chain-box { position:relative; background:var(--ag-modal-bg,var(--ag-card-bg,#fff)); border-radius:12px; max-width:92vw; max-height:88vh; overflow:auto; padding:16px 18px; box-shadow:0 12px 48px rgba(0,0,0,.22); min-width:520px; }
.ag-dash-panel .ag-chain-head { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:8px; }
.ag-dash-panel .ag-chain-title { font-size:15px; font-weight:700; }
.ag-dash-panel .ag-chain-close { border:none; background:transparent; font-size:22px; line-height:1; color:var(--ag-text-secondary); cursor:pointer; padding:0 4px; }
.ag-dash-panel .ag-chain-close:hover { color:var(--ag-text); }
.ag-dash-panel .ag-chain-meta { display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin-bottom:8px; font-size:11px; color:var(--ag-text-secondary); }
.ag-dash-panel .ag-chain-property { display:inline-flex; align-items:center; gap:6px; padding:2px 8px; border-radius:6px; background:var(--ag-red-soft); color:var(--ag-red,#DF4436); font-size:11px; font-weight:700; }
.ag-dash-panel .ag-chain-expr { display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin:6px 0 4px; font-size:11px; }
.ag-dash-panel .ag-expr-label { color:var(--ag-text-secondary); font-size:10px; font-weight:600; margin-right:4px; }
.ag-dash-panel .ag-expr-token { display:inline-flex; flex-direction:column; align-items:center; padding:3px 8px; border-radius:6px; background:var(--ag-code-bg,#F5F5F7); border:1px solid var(--ag-divider,#E5E5EA); }
.ag-dash-panel .ag-expr-token b { font-size:11px; }
.ag-dash-panel .ag-expr-token small { font-size:9px; color:var(--ag-text-secondary); }
.ag-dash-panel .ag-expr-arrow { color:var(--ag-text-secondary); font-size:12px; }
.ag-dash-panel .ag-chain-graph { overflow:auto; padding:8px 0; border-top:1px solid var(--ag-divider,#E5E5EA); border-bottom:1px solid var(--ag-divider,#E5E5EA); }
.ag-dash-panel .ag-chain-legend { margin-top:6px; font-size:10px; color:var(--ag-text-secondary); display:flex; gap:14px; flex-wrap:wrap; }
.ag-dash-panel .ag-chain-reason { margin-top:10px; font-size:12px; color:var(--ag-text); line-height:1.5; word-break:break-word; }
/* 拖拽手柄：始终可见的细线 + 14px 命中区（跨列边界两侧各 7px，更容易点中） */
.ag-dash-panel .ag-col-resizer {
    position: absolute; right: -7px; top: 0; bottom: 0; width: 14px;
    cursor: col-resize; user-select: none; z-index: 5;
    background: transparent;
    /* 拖动手势交给 pointer 事件：默认 touch-action 下浏览器会把按住拖动判定为
     * 滚动/缩放手势并派发 pointercancel */
    touch-action: none;
}
.ag-dash-panel .ag-col-resizer::after {
    content: ''; position: absolute; left: 7px; top: 0; bottom: 0; width: 1px;
    background: var(--ag-divider);
}
.ag-dash-panel .ag-col-resizer:hover::after, .ag-dash-panel .ag-col-resizer.ag-dragging::after {
    background: var(--ag-accent); width: 2px;
}
.ag-dash-panel .ag-toast {
    position: fixed; left: 50%; bottom: 60px; transform: translateX(-50%) translateY(20px);
    background: var(--ag-card-bg); color: var(--ag-text); border: 1px solid var(--ag-card-border);
    padding: 10px 18px; border-radius: 10px; box-shadow: 0 4px 16px rgba(0,0,0,.12);
    font-size: var(--fs-base); opacity: 0; pointer-events: none; transition: all .25s; z-index: 100000;
}
.ag-dash-panel .ag-toast.ag-toast-show { opacity: 1; transform: translateX(-50%) translateY(0); }
.ag-dash-panel .ag-toast.is-error { color: var(--ag-red); border-color: var(--ag-danger-border); background: var(--ag-danger-bg); }
/* 单元格溢出时的自定义 tooltip（支持换行，长 reason 友好） */
.ag-cell-tooltip {
    position: fixed; z-index: 100001; max-width: 520px;
    background: var(--ag-card-bg); color: var(--ag-text);
    border: 1px solid var(--ag-card-border); border-radius: 8px;
    padding: 8px 12px; font-size: var(--fs-md); line-height: 1.5;
    box-shadow: 0 4px 16px rgba(0,0,0,.14); pointer-events: none;
    white-space: pre-wrap; word-break: break-word;
}

/* ── 判定依据：Source / 状态徽标 + 详情列 + 详情抽屉（对齐引擎 Python 看板） ── */
.ag-dash-panel .ag-source-badge {
    display: inline-block; margin-left: 4px; padding: 1px 6px; border-radius: 8px;
    font-size: 10px; font-weight: 600; background: var(--ag-code-bg); color: var(--ag-text-secondary);
    border: 1px solid var(--ag-divider); cursor: help; vertical-align: middle;
}
.ag-dash-panel .ag-source-badge.src-l3 {
    background: rgba(223,68,54,.08); color: var(--ag-accent); border-color: rgba(223,68,54,.2);
}
.ag-dash-panel .ag-source-badge.src-allow {
    background: var(--ag-green-soft); color: var(--ag-green); border-color: var(--ag-green-soft-border);
}
.ag-dash-panel .ag-source-badge.src-degraded {
    background: var(--ag-orange-soft); color: var(--ag-orange); border-color: var(--ag-orange-soft-border);
}
.ag-dash-panel .ag-source-badge.src-legacy { border-style: dashed; }
/* 风险徽章（与 Python 看板 badge-low/medium/high/critical 对齐） */
.ag-dash-panel .badge-low { background: var(--ag-green-soft); color: var(--ag-green); }
.ag-dash-panel .badge-medium { background: rgba(255,204,0,.16); color: #A67C00; }
.ag-dash-panel .badge-high { background: var(--ag-orange-soft); color: var(--ag-orange); }
.ag-dash-panel .badge-critical { background: var(--ag-red-soft); color: var(--ag-red); }
.ag-dash-panel .ag-status-badge {
    display: inline-block; margin-left: 4px; padding: 1px 6px; border-radius: 8px;
    font-size: 10px; font-weight: 600; background: var(--ag-orange-soft); color: var(--ag-orange);
    border: 1px solid var(--ag-orange-soft-border); cursor: help; vertical-align: middle;
}
.ag-dash-panel .ag-status-badge.ask {
    background: rgba(223,68,54,.08); color: var(--ag-accent); border-color: rgba(223,68,54,.2);
}
/* AgentGate 0.9.29 自带的列宽按钮：dashboard 脚本不会执行（HTML 经 innerHTML 注入），
   而且 OpenDesk 已在 .ag-tab-actions 里提供可用的中文按钮，隐藏避免重复与错位。 */
.ag-dash-panel #set-col-defaults,
.ag-dash-panel #reset-col-widths { display: none !important; }
/* 语言由 OpenDesk 自身 locale 决定；看板脚本不执行，内置切换按钮无效，隐藏避免误导。 */
.ag-dash-panel #lang-switch { display: none !important; }
.ag-dash-panel .ag-detail-link {
    color: var(--ag-accent); font-size: 12px; text-decoration: none; white-space: nowrap; cursor: pointer;
}
.ag-dash-panel .ag-detail-link:hover { text-decoration: underline; }
.ag-dash-panel #calls-panel thead th.ag-detail-th,
.ag-dash-panel #calls-panel td.ag-detail-cell { width: 66px; min-width: 66px; }
.ag-dash-panel .ag-detail-modal {
    position: fixed; inset: 0; display: none; align-items: center; justify-content: center; z-index: 100002;
}
.ag-dash-panel .ag-detail-modal.show { display: flex; }
.ag-dash-panel .ag-detail-backdrop { position: absolute; inset: 0; background: rgba(0,0,0,.35); }
.ag-dash-panel .ag-detail-box {
    position: relative; display: flex; flex-direction: column;
    width: min(980px, 92vw); min-width: 0; max-height: 88vh;
    background: var(--ag-modal-bg, var(--ag-card-bg, #fff)); border-radius: 12px;
    padding: 16px 18px; box-shadow: 0 12px 48px rgba(0,0,0,.22);
}
.ag-dash-panel .ag-detail-head {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 8px;
}
.ag-dash-panel .ag-detail-title { font-size: 15px; font-weight: 700; color: var(--ag-text); }
.ag-dash-panel .ag-detail-close {
    border: none; background: transparent; font-size: 22px; line-height: 1; color: var(--ag-text-secondary);
    cursor: pointer; padding: 0 4px;
}
.ag-dash-panel .ag-detail-close:hover { color: var(--ag-text); }
.ag-dash-panel .ag-detail-content { overflow: auto; max-height: calc(88vh - 64px); }
.ag-dash-panel .detail-section { margin-top: 14px; }
.ag-dash-panel .detail-section h4 {
    margin: 0 0 8px; font-size: 12px; color: var(--ag-text-secondary);
    text-transform: uppercase; letter-spacing: .4px;
}
.ag-dash-panel .detail-kv {
    display: grid; grid-template-columns: 150px 1fr; gap: 6px 12px;
    font-size: 12px; line-height: 1.5;
}
.ag-dash-panel .detail-kv .k { color: var(--ag-text-secondary); }
.ag-dash-panel .detail-kv .v { color: var(--ag-text); word-break: break-word; }
.ag-dash-panel .detail-pre {
    margin: 0; padding: 10px 12px; border: 1px solid var(--ag-divider); border-radius: 8px;
    background: var(--ag-code-bg); max-height: 280px; overflow: auto; white-space: pre-wrap;
    word-break: break-all; font-size: 11px; line-height: 1.45; color: var(--ag-text);
}
.ag-dash-panel .detail-actions { display: flex; gap: 8px; margin: 10px 0 2px; }
.ag-dash-panel .detail-actions button {
    padding: 5px 10px; border-radius: 6px; border: 1px solid var(--ag-divider);
    background: var(--ag-card-bg); color: var(--ag-accent); font-size: 12px; cursor: pointer;
}
.ag-dash-panel .detail-actions button:hover { background: var(--ag-accent); color: #fff; border-color: var(--ag-accent); }
.ag-dash-panel .detail-empty { color: var(--ag-text-secondary); font-size: 12px; }
`;

const DASH_DARK = `
/* Dashboard Modern Theme - Dark */
.ag-dash-panel {
    background: transparent !important;
    padding: 0 !important;
}
.ag-dash-panel > * {
    animation: dashFadeIn .3s ease;
}
@keyframes dashFadeIn {
    from { opacity: 0; transform: translateY(8px); }
    to { opacity: 1; transform: translateY(0); }
}

/* Header */
.ag-dash-panel .dashboard-header,
.ag-dash-panel > div:first-child {
    background: var(--ag-card-bg) !important;
    border-radius: 14px !important;
    border: 1px solid var(--ag-card-border) !important;
    padding: 16px 20px !important;
    margin-bottom: 16px !important;
    box-shadow: 0 4px 16px rgba(0,0,0,.2) !important;
    display: flex !important;
    align-items: center !important;
    justify-content: space-between !important;
}
.ag-dash-panel .dashboard-header h1,
.ag-dash-panel .dashboard-header .title,
.ag-dash-panel > div:first-child h1,
.ag-dash-panel > div:first-child .title {
    font-size: 18px !important;
    font-weight: 600 !important;
    color: var(--ag-text-heading) !important;
    margin: 0 !important;
    display: flex !important;
    align-items: center !important;
    gap: 8px !important;
}
.ag-dash-panel .dashboard-header h1::before,
.ag-dash-panel .dashboard-header .title::before {
    content: '' !important;
    display: block !important;
    width: 4px !important;
    height: 18px !important;
    background: var(--ag-accent) !important;
    border-radius: 2px !important;
}
.ag-dash-panel .clock,
.ag-dash-panel #clock {
    font-size: var(--fs-base) !important;
    color: var(--ag-text-tertiary) !important;
    font-variant-numeric: tabular-nums !important;
}

/* Stats Cards */
.ag-dash-panel .stats-row,
.ag-dash-panel .stats,
.ag-dash-panel > div:nth-child(2) {
    display: grid !important;
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)) !important;
    gap: 12px !important;
    margin-bottom: 16px !important;
}
.ag-dash-panel .stat-card,
.ag-dash-panel .stat,
.ag-dash-panel [class*="stat"] {
    background: var(--ag-card-bg) !important;
    border-radius: 12px !important;
    border: 1px solid var(--ag-card-border) !important;
    padding: 14px 16px !important;
    box-shadow: 0 4px 16px rgba(0,0,0,.2) !important;
    transition: transform .2s, box-shadow .2s !important;
}
.ag-dash-panel .stat-card:hover,
.ag-dash-panel .stat:hover {
    transform: translateY(-2px) !important;
    box-shadow: 0 6px 20px rgba(0,0,0,.3) !important;
}
.ag-dash-panel .stat-label,
.ag-dash-panel .stat-card .label {
    font-size: var(--fs-sm) !important;
    font-weight: 500 !important;
    color: var(--ag-text-secondary) !important;
    text-transform: uppercase !important;
    letter-spacing: .5px !important;
    margin-bottom: 6px !important;
}
.ag-dash-panel .stat-value,
.ag-dash-panel .stat-card .value {
    font-size: 28px !important;
    font-weight: 700 !important;
    color: var(--ag-text-heading) !important;
    font-variant-numeric: tabular-nums !important;
    line-height: 1 !important;
}
.ag-dash-panel .stat-value.allow,
.ag-dash-panel .stat-card .value.allow { color: var(--ag-green) !important; }
.ag-dash-panel .stat-value.deny,
.ag-dash-panel .stat-card .value.deny { color: var(--ag-red) !important; }
.ag-dash-panel .stat-value.latency,
.ag-dash-panel .stat-card .value.latency { font-size: 22px !important; }

/* Risk Bar */
.ag-dash-panel .risk-bar,
.ag-dash-panel [id="risk-bar"],
.ag-dash-panel .risk-segment {
    height: 6px !important;
    border-radius: 3px !important;
    overflow: hidden !important;
    margin-bottom: 10px !important;
    background: var(--ag-divider) !important;
}
.ag-dash-panel .risk-bar > div,
.ag-dash-panel [id="risk-bar"] > div {
    height: 100% !important;
    transition: width .3s ease !important;
}
.ag-dash-panel .risk-legend,
.ag-dash-panel [id="risk-legend"] {
    display: flex !important;
    flex-wrap: wrap !important;
    gap: 12px !important;
    font-size: var(--fs-sm) !important;
    color: var(--ag-text-secondary) !important;
}
.ag-dash-panel .risk-dot {
    display: inline-block !important;
    width: 6px !important;
    height: 6px !important;
    border-radius: 50% !important;
    margin-right: 4px !important;
    vertical-align: middle !important;
}

/* Tabs */
.ag-dash-panel .tabs,
.ag-dash-panel .tab-bar {
    display: flex !important;
    gap: 4px !important;
    border-bottom: 1px solid var(--ag-divider) !important;
    padding-bottom: 0 !important;
    margin-bottom: 16px !important;
}
.ag-dash-panel .tab {
    padding: 8px 16px !important;
    font-size: var(--fs-base) !important;
    font-weight: 500 !important;
    color: var(--ag-tab-inactive) !important;
    cursor: pointer !important;
    border-bottom: 2px solid transparent !important;
    margin-bottom: -1px !important;
    transition: color .2s !important;
    user-select: none !important;
    background: none !important;
    border-top: none !important;
    border-left: none !important;
    border-right: none !important;
    border-radius: 0 !important;
}
.ag-dash-panel .tab:hover { color: var(--ag-text) !important; }
.ag-dash-panel .tab.active {
    color: var(--ag-accent) !important;
    border-bottom-color: var(--ag-tab-active-border) !important;
}

/* Tables */
.ag-dash-panel table {
    width: 100% !important;
    border-collapse: collapse !important;
    font-size: var(--fs-md) !important;
    background: var(--ag-card-bg) !important;
    border-radius: 12px !important;
    border: 1px solid var(--ag-card-border) !important;
    overflow: hidden !important;
    box-shadow: 0 4px 16px rgba(0,0,0,.2) !important;
}
.ag-dash-panel thead { background: transparent !important; }
.ag-dash-panel th {
    padding: 12px 14px !important;
    text-align: left !important;
    font-size: var(--fs-sm) !important;
    font-weight: 600 !important;
    color: var(--ag-text-secondary) !important;
    text-transform: uppercase !important;
    letter-spacing: .5px !important;
    border-bottom: 1px solid var(--ag-divider) !important;
    background: transparent !important;
}
.ag-dash-panel td {
    padding: 10px 14px !important;
    color: var(--ag-text) !important;
    border-bottom: 1px solid var(--ag-divider) !important;
    vertical-align: middle !important;
}
.ag-dash-panel tbody tr:last-child td { border-bottom: none !important; }
.ag-dash-panel tbody tr {
    transition: background .15s !important;
}
.ag-dash-panel tbody tr:hover {
    background: rgba(223,68,54,.06) !important;
}
.ag-dash-panel code {
    background: var(--ag-code-bg) !important;
    padding: 2px 6px !important;
    border-radius: 4px !important;
    font-family: 'SF Mono', 'JetBrains Mono', monospace !important;
    font-size: var(--fs-sm) !important;
    color: var(--ag-text) !important;
}

/* Badges */
.ag-dash-panel .badge,
.ag-dash-panel [class*="badge"] {
    display: inline-flex !important;
    align-items: center !important;
    padding: 2px 8px !important;
    border-radius: 6px !important;
    font-size: var(--fs-xs) !important;
    font-weight: 600 !important;
    text-transform: uppercase !important;
    letter-spacing: .3px !important;
}
.ag-dash-panel .badge-allow,
.ag-dash-panel [class*="badge-allow"] {
    background: var(--ag-badge-allow-bg) !important;
    color: var(--ag-green) !important;
}
.ag-dash-panel .badge-deny,
.ag-dash-panel [class*="badge-deny"] {
    background: var(--ag-badge-deny-bg) !important;
    color: var(--ag-red) !important;
}

/* Scrollbar */
.ag-dash-panel ::-webkit-scrollbar { width: 6px; height: 6px; }
.ag-dash-panel ::-webkit-scrollbar-track { background: transparent; }
.ag-dash-panel ::-webkit-scrollbar-thumb { background: rgba(255,255,255,.15); border-radius: 3px; }
.ag-dash-panel ::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,.25); }

/* Recent Calls — 控制条 + 勾选框列 + 列宽拖动 + toast（变量自动适配深色） */
.ag-dash-panel .ag-calls-bar {
    display: flex; align-items: center; gap: 10px;
    padding: 8px 14px; font-size: var(--fs-md);
    background: var(--ag-card-bg); border: 1px solid var(--ag-card-border);
    border-radius: 10px; margin-bottom: 8px;
}
.ag-dash-panel .ag-calls-bar .ag-selected-count { color: var(--ag-text-secondary); }
.ag-dash-panel .ag-th-check input[type='checkbox'], .ag-dash-panel .ag-check-cell input[type='checkbox'] { cursor: pointer; margin: 0; }
.ag-dash-panel .ag-toolbar-spacer { flex: 1; }
/* tabs 行内的入口按钮组（删除记录/复制记录）：容器 margin-left:auto 推到行末右对齐成组 */
.ag-dash-panel .ag-tab-actions {
    margin-left: auto; align-self: center; margin-bottom: 4px;
    display: inline-flex; align-items: center; gap: 8px;
}
.ag-dash-panel .ag-tab-actions .ag-tab-action { margin-left: 0; }
/* 「复制记录」入口（与删除记录挨着）保留显示 —— OpenDesk 自己的多选复制入口。 */
/* AgentGate 0.9.19 dashboard **自带**的复制入口（#enter-copy 文本即 "Copy Records"）
   与复制工具栏（#copy-bar）：OpenDesk 已有自己的多选复制工具栏，隐藏避免两个入口并存。 */
.ag-dash-panel #enter-copy { display: none !important; }
.ag-dash-panel #copy-bar { display: none !important; }
/* 复制格式切换器（TSV/JSON segmented control）+ 工具栏内 delete/copy 按钮组 */
.ag-dash-panel .ag-copy-fmt { display: inline-flex; border: 1px solid var(--ag-input-border); border-radius: 6px; overflow: hidden; }
.ag-dash-panel .ag-fmt-btn { padding: 4px 12px; font-size: var(--fs-md); border: none; background: transparent; color: var(--ag-text-secondary); cursor: pointer; transition: all .15s; }
.ag-dash-panel .ag-fmt-btn.active { background: var(--ag-accent); color: #fff; }
.ag-dash-panel .ag-bar-group { display: inline-flex; align-items: center; gap: 8px; }
.ag-dash-panel .ag-btn-danger, .ag-dash-panel .ag-btn-ghost {
    padding: 5px 12px; border-radius: 6px; font-size: var(--fs-md); cursor: pointer; transition: all .15s;
}
.ag-dash-panel .ag-btn-danger {
    border: 1px solid var(--ag-danger-border); background: var(--ag-danger-bg); color: var(--ag-red);
}
.ag-dash-panel .ag-btn-danger:not(:disabled):hover { background: var(--ag-red); color: #fff; border-color: var(--ag-red); }
.ag-dash-panel .ag-btn-danger:disabled { opacity: 0.4; cursor: default; }
.ag-dash-panel .ag-btn-ghost { border: 1px solid var(--ag-input-border); background: transparent; color: var(--ag-text-secondary); }
.ag-dash-panel .ag-btn-ghost:hover { background: var(--ag-code-bg); color: var(--ag-text); }
.ag-dash-panel .ag-th-check, .ag-dash-panel .ag-check-cell { width: 48px !important; min-width: 48px !important; text-align: center !important; }
.ag-dash-panel .ag-row-check { cursor: pointer; }

/* 列宽：table-layout:fixed，默认宽度足够显示典型内容，超宽可横向滚动。
   ⚠️ 列序以 **AgentGate 0.9.34** 的 dashboard 为准（共 13 列，含详情）：
   复选框 | Time | Agent | Session | Tool | Command | Decision | Risk | Async L3 | Latency | Reason | Detail | Action
   nth-child 必须随列序同步，否则 table-layout:fixed 下所有列宽度整体错位
   （表头与内容对不上）。 */
/* ⚠️ 必须是 max-content 而不是 auto：table 的 width:auto 会**撑满容器**，
   配合 table-layout:fixed 时拖宽一列会把其他列压缩回容器宽度（"总宽被锁死、
   其他列跟着变"）；max-content 让表格宽度 = 列宽总和，超容器时横向滚动。 */
.ag-dash-panel #calls-panel table { table-layout: fixed; width: max-content; min-width: 1997px; } /* 列宽总和：默认就比面板宽，横向滚动条常显 */
/* 横向滚动条**常显**：WSLg/Electron 的 overlay 滚动条在不操作时隐藏，用户会以为
   表格右侧被裁掉、够不到最右列（拖宽后尤其明显）。这里用自定义样式强制可见。 */
.ag-dash-panel #calls-panel .table-wrap { overflow-x: auto; }
.ag-dash-panel #calls-panel .table-wrap::-webkit-scrollbar { height: 10px; }
.ag-dash-panel #calls-panel .table-wrap::-webkit-scrollbar-thumb { background: rgba(0,0,0,.28); border-radius: 5px; }
.ag-dash-panel #calls-panel .table-wrap::-webkit-scrollbar-thumb:hover { background: rgba(0,0,0,.45); }
.ag-dash-panel #calls-panel .table-wrap::-webkit-scrollbar-track { background: transparent; }
.ag-dash-panel #calls-panel thead th { position: relative; overflow: visible; white-space: nowrap; }
.ag-dash-panel #calls-panel td { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 默认列宽（据 db 实际内容：command avg93/p90 145、reason avg36/p90 66/max 227）：
   勾选框48 / Time 123 / Agent 94 / Session 162 / Tool 178 / Command 425 /
   Decision 76 / Risk 70 / Async L3 96 / Latency 140 / Reason 402 / Detail 66 / Action 117 */
.ag-dash-panel #calls-panel thead th:nth-child(1), .ag-dash-panel #calls-panel td:nth-child(1) { width: 48px; }
.ag-dash-panel #calls-panel thead th:nth-child(2), .ag-dash-panel #calls-panel td:nth-child(2) { width: 123px; }
.ag-dash-panel #calls-panel thead th:nth-child(3), .ag-dash-panel #calls-panel td:nth-child(3) { width: 94px; }
.ag-dash-panel #calls-panel thead th:nth-child(4), .ag-dash-panel #calls-panel td:nth-child(4) { width: 162px; }
.ag-dash-panel #calls-panel thead th:nth-child(5), .ag-dash-panel #calls-panel td:nth-child(5) { width: 178px; }
.ag-dash-panel #calls-panel thead th:nth-child(6), .ag-dash-panel #calls-panel td:nth-child(6) { width: 425px; }
.ag-dash-panel #calls-panel thead th:nth-child(7), .ag-dash-panel #calls-panel td:nth-child(7) { width: 76px; }
.ag-dash-panel #calls-panel thead th:nth-child(8), .ag-dash-panel #calls-panel td:nth-child(8) { width: 70px; }
.ag-dash-panel #calls-panel thead th:nth-child(9), .ag-dash-panel #calls-panel td:nth-child(9) { width: 96px; }
.ag-dash-panel #calls-panel thead th:nth-child(10), .ag-dash-panel #calls-panel td:nth-child(10) { width: 140px; }
.ag-dash-panel #calls-panel thead th:nth-child(11), .ag-dash-panel #calls-panel td:nth-child(11) { width: 402px; }
.ag-dash-panel #calls-panel thead th:nth-child(12), .ag-dash-panel #calls-panel td:nth-child(12) { width: 66px; }
.ag-dash-panel #calls-panel thead th:nth-child(13), .ag-dash-panel #calls-panel td:nth-child(13) { width: 117px; }
/* 组合式攻击链：行内按钮 + 弹窗 + 性质表达式 + 图例 */
.ag-dash-panel .ag-chain-btn { padding:2px 8px; border-radius:5px; border:1px solid var(--ag-accent); background:transparent; color:var(--ag-accent); font-size:11px; font-weight:600; cursor:pointer; white-space:nowrap; }
.ag-dash-panel .ag-chain-btn:hover { background:var(--ag-accent); color:#fff; }
.ag-dash-panel .ag-chain-modal { position:fixed; inset:0; display:none; align-items:center; justify-content:center; z-index:1000; }
.ag-dash-panel .ag-chain-modal.show { display:flex; }
.ag-dash-panel .ag-chain-backdrop { position:absolute; inset:0; background:rgba(0,0,0,.35); }
.ag-dash-panel .ag-chain-box { position:relative; background:var(--ag-modal-bg,var(--ag-card-bg,#fff)); border-radius:12px; max-width:92vw; max-height:88vh; overflow:auto; padding:16px 18px; box-shadow:0 12px 48px rgba(0,0,0,.22); min-width:520px; }
.ag-dash-panel .ag-chain-head { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:8px; }
.ag-dash-panel .ag-chain-title { font-size:15px; font-weight:700; }
.ag-dash-panel .ag-chain-close { border:none; background:transparent; font-size:22px; line-height:1; color:var(--ag-text-secondary); cursor:pointer; padding:0 4px; }
.ag-dash-panel .ag-chain-close:hover { color:var(--ag-text); }
.ag-dash-panel .ag-chain-meta { display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin-bottom:8px; font-size:11px; color:var(--ag-text-secondary); }
.ag-dash-panel .ag-chain-property { display:inline-flex; align-items:center; gap:6px; padding:2px 8px; border-radius:6px; background:var(--ag-red-soft); color:var(--ag-red,#DF4436); font-size:11px; font-weight:700; }
.ag-dash-panel .ag-chain-expr { display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin:6px 0 4px; font-size:11px; }
.ag-dash-panel .ag-expr-label { color:var(--ag-text-secondary); font-size:10px; font-weight:600; margin-right:4px; }
.ag-dash-panel .ag-expr-token { display:inline-flex; flex-direction:column; align-items:center; padding:3px 8px; border-radius:6px; background:var(--ag-code-bg,#F5F5F7); border:1px solid var(--ag-divider,#E5E5EA); }
.ag-dash-panel .ag-expr-token b { font-size:11px; }
.ag-dash-panel .ag-expr-token small { font-size:9px; color:var(--ag-text-secondary); }
.ag-dash-panel .ag-expr-arrow { color:var(--ag-text-secondary); font-size:12px; }
.ag-dash-panel .ag-chain-graph { overflow:auto; padding:8px 0; border-top:1px solid var(--ag-divider,#E5E5EA); border-bottom:1px solid var(--ag-divider,#E5E5EA); }
.ag-dash-panel .ag-chain-legend { margin-top:6px; font-size:10px; color:var(--ag-text-secondary); display:flex; gap:14px; flex-wrap:wrap; }
.ag-dash-panel .ag-chain-reason { margin-top:10px; font-size:12px; color:var(--ag-text); line-height:1.5; word-break:break-word; }
/* 拖拽手柄：始终可见的细线 + 14px 命中区（跨列边界两侧各 7px，更容易点中） */
.ag-dash-panel .ag-col-resizer {
    position: absolute; right: -7px; top: 0; bottom: 0; width: 14px;
    cursor: col-resize; user-select: none; z-index: 5;
    background: transparent;
    /* 拖动手势交给 pointer 事件：默认 touch-action 下浏览器会把按住拖动判定为
     * 滚动/缩放手势并派发 pointercancel */
    touch-action: none;
}
.ag-dash-panel .ag-col-resizer::after {
    content: ''; position: absolute; left: 7px; top: 0; bottom: 0; width: 1px;
    background: var(--ag-divider);
}
.ag-dash-panel .ag-col-resizer:hover::after, .ag-dash-panel .ag-col-resizer.ag-dragging::after {
    background: var(--ag-accent); width: 2px;
}
.ag-dash-panel .ag-toast {
    position: fixed; left: 50%; bottom: 60px; transform: translateX(-50%) translateY(20px);
    background: var(--ag-card-bg); color: var(--ag-text); border: 1px solid var(--ag-card-border);
    padding: 10px 18px; border-radius: 10px; box-shadow: 0 4px 16px rgba(0,0,0,.12);
    font-size: var(--fs-base); opacity: 0; pointer-events: none; transition: all .25s; z-index: 100000;
}
.ag-dash-panel .ag-toast.ag-toast-show { opacity: 1; transform: translateX(-50%) translateY(0); }
.ag-dash-panel .ag-toast.is-error { color: var(--ag-red); border-color: var(--ag-danger-border); background: var(--ag-danger-bg); }
/* 单元格溢出时的自定义 tooltip（支持换行，长 reason 友好） */
.ag-cell-tooltip {
    position: fixed; z-index: 100001; max-width: 520px;
    background: var(--ag-card-bg); color: var(--ag-text);
    border: 1px solid var(--ag-card-border); border-radius: 8px;
    padding: 8px 12px; font-size: var(--fs-md); line-height: 1.5;
    box-shadow: 0 4px 16px rgba(0,0,0,.14); pointer-events: none;
    white-space: pre-wrap; word-break: break-word;
}

/* ── 判定依据：Source / 状态徽标 + 详情列 + 详情抽屉（对齐引擎 Python 看板） ── */
.ag-dash-panel .ag-source-badge {
    display: inline-block; margin-left: 4px; padding: 1px 6px; border-radius: 8px;
    font-size: 10px; font-weight: 600; background: var(--ag-code-bg); color: var(--ag-text-secondary);
    border: 1px solid var(--ag-divider); cursor: help; vertical-align: middle;
}
.ag-dash-panel .ag-source-badge.src-l3 {
    background: rgba(223,68,54,.08); color: var(--ag-accent); border-color: rgba(223,68,54,.2);
}
.ag-dash-panel .ag-source-badge.src-allow {
    background: var(--ag-green-soft); color: var(--ag-green); border-color: var(--ag-green-soft-border);
}
.ag-dash-panel .ag-source-badge.src-degraded {
    background: var(--ag-orange-soft); color: var(--ag-orange); border-color: var(--ag-orange-soft-border);
}
.ag-dash-panel .ag-source-badge.src-legacy { border-style: dashed; }
/* 风险徽章（与 Python 看板 badge-low/medium/high/critical 对齐） */
.ag-dash-panel .badge-low { background: var(--ag-green-soft); color: var(--ag-green); }
.ag-dash-panel .badge-medium { background: rgba(255,204,0,.16); color: #FFD60A; }
.ag-dash-panel .badge-high { background: var(--ag-orange-soft); color: var(--ag-orange); }
.ag-dash-panel .badge-critical { background: var(--ag-red-soft); color: var(--ag-red); }
.ag-dash-panel .ag-status-badge {
    display: inline-block; margin-left: 4px; padding: 1px 6px; border-radius: 8px;
    font-size: 10px; font-weight: 600; background: var(--ag-orange-soft); color: var(--ag-orange);
    border: 1px solid var(--ag-orange-soft-border); cursor: help; vertical-align: middle;
}
.ag-dash-panel .ag-status-badge.ask {
    background: rgba(223,68,54,.08); color: var(--ag-accent); border-color: rgba(223,68,54,.2);
}
/* AgentGate 0.9.29 自带的列宽按钮：dashboard 脚本不会执行（HTML 经 innerHTML 注入），
   而且 OpenDesk 已在 .ag-tab-actions 里提供可用的中文按钮，隐藏避免重复与错位。 */
.ag-dash-panel #set-col-defaults,
.ag-dash-panel #reset-col-widths { display: none !important; }
/* 语言由 OpenDesk 自身 locale 决定；看板脚本不执行，内置切换按钮无效，隐藏避免误导。 */
.ag-dash-panel #lang-switch { display: none !important; }
.ag-dash-panel .ag-detail-link {
    color: var(--ag-accent); font-size: 12px; text-decoration: none; white-space: nowrap; cursor: pointer;
}
.ag-dash-panel .ag-detail-link:hover { text-decoration: underline; }
.ag-dash-panel #calls-panel thead th.ag-detail-th,
.ag-dash-panel #calls-panel td.ag-detail-cell { width: 66px; min-width: 66px; }
.ag-dash-panel .ag-detail-modal {
    position: fixed; inset: 0; display: none; align-items: center; justify-content: center; z-index: 100002;
}
.ag-dash-panel .ag-detail-modal.show { display: flex; }
.ag-dash-panel .ag-detail-backdrop { position: absolute; inset: 0; background: rgba(0,0,0,.35); }
.ag-dash-panel .ag-detail-box {
    position: relative; display: flex; flex-direction: column;
    width: min(980px, 92vw); min-width: 0; max-height: 88vh;
    background: var(--ag-modal-bg, var(--ag-card-bg, #fff)); border-radius: 12px;
    padding: 16px 18px; box-shadow: 0 12px 48px rgba(0,0,0,.22);
}
.ag-dash-panel .ag-detail-head {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 8px;
}
.ag-dash-panel .ag-detail-title { font-size: 15px; font-weight: 700; color: var(--ag-text); }
.ag-dash-panel .ag-detail-close {
    border: none; background: transparent; font-size: 22px; line-height: 1; color: var(--ag-text-secondary);
    cursor: pointer; padding: 0 4px;
}
.ag-dash-panel .ag-detail-close:hover { color: var(--ag-text); }
.ag-dash-panel .ag-detail-content { overflow: auto; max-height: calc(88vh - 64px); }
.ag-dash-panel .detail-section { margin-top: 14px; }
.ag-dash-panel .detail-section h4 {
    margin: 0 0 8px; font-size: 12px; color: var(--ag-text-secondary);
    text-transform: uppercase; letter-spacing: .4px;
}
.ag-dash-panel .detail-kv {
    display: grid; grid-template-columns: 150px 1fr; gap: 6px 12px;
    font-size: 12px; line-height: 1.5;
}
.ag-dash-panel .detail-kv .k { color: var(--ag-text-secondary); }
.ag-dash-panel .detail-kv .v { color: var(--ag-text); word-break: break-word; }
.ag-dash-panel .detail-pre {
    margin: 0; padding: 10px 12px; border: 1px solid var(--ag-divider); border-radius: 8px;
    background: var(--ag-code-bg); max-height: 280px; overflow: auto; white-space: pre-wrap;
    word-break: break-all; font-size: 11px; line-height: 1.45; color: var(--ag-text);
}
.ag-dash-panel .detail-actions { display: flex; gap: 8px; margin: 10px 0 2px; }
.ag-dash-panel .detail-actions button {
    padding: 5px 10px; border-radius: 6px; border: 1px solid var(--ag-divider);
    background: var(--ag-card-bg); color: var(--ag-accent); font-size: 12px; cursor: pointer;
}
.ag-dash-panel .detail-actions button:hover { background: var(--ag-accent); color: #fff; border-color: var(--ag-accent); }
.ag-dash-panel .detail-empty { color: var(--ag-text-secondary); font-size: 12px; }
`;

function injectDashTheme(panel: HTMLElement): void {
    const dark = isDark();
    panel.querySelector('#ag-dash-theme')?.remove();

    // 添加统一的容器类
    panel.classList.add('ag-dash-panel');

    if (dark) {
        panel.classList.add('ag-dash-dark');
        panel.classList.remove('ag-dash-light');
        const s = document.createElement('style');
        s.id = 'ag-dash-theme';
        s.textContent = DASH_DARK;
        panel.insertBefore(s, panel.firstChild);
    } else {
        panel.classList.add('ag-dash-light');
        panel.classList.remove('ag-dash-dark');
        const s = document.createElement('style');
        s.id = 'ag-dash-theme';
        s.textContent = DASH_LIGHT;
        panel.insertBefore(s, panel.firstChild);
    }
}

/** 根据当前 locale 替换 dashboard HTML 中的英文文本为中文 */
function injectDashLocale(panel: HTMLElement): void {
    // 标题中英文都覆盖（dashboard 自带英文 "AgentGate Dashboard"，与中文标题语义不匹配），
    // 保留 live-dot 绿点
    const h1 = panel.querySelector('.header h1') as HTMLElement | null;
    if (h1) {
        h1.innerHTML = `<span class="live-dot"></span>${isZh() ? '安全防护实时状态' : 'Security Protection Status'}`;
    }
    if (!isZh()) return; // 其余文本英文时不需要替换（dashboard 默认就是英文）
    const replace = (selector: string, text: string) => {
        const el = panel.querySelector(selector);
        if (el) el.textContent = text;
    };
    // Header 已在函数开头统一处理（中英覆盖，保留绿点）
    // Stats card labels ( Agents / Sessions / Tool Calls / Allow / Deny / Avg Latency )
    const labels = panel.querySelectorAll('.card .label');
    const zhLabels = ['智能体', '会话', '工具调用', '放行', '拦截', '平均延迟'];
    labels.forEach((l, i) => {
        if (zhLabels[i]) l.textContent = zhLabels[i];
    });
    // Tab labels ( Recent Calls / Agents / Timeline )
    const tabs = panel.querySelectorAll('.tab');
    const zhTabs = ['近期调用', '智能体', '时间线'];
    tabs.forEach((t, i) => {
        if (zhTabs[i]) t.textContent = zhTabs[i];
    });
    // Table headers —— 按表分别本地化（不要用全局 th 索引！）
    // AgentGate 的 dashboard 列结构随版本变化（0.9.19 的 Calls 表新增「复选框」和
    // 「Tool」列；OpenDesk 再补「详情」列，共 12 列）。全局索引会让一处列数变化
    // 把后面所有表整体串位。
    const localizeTable = (table: Element | null | undefined, labels: string[]) => {
        table?.querySelectorAll('thead th').forEach((th, i) => {
            if (i < labels.length) th.textContent = labels[i];
        });
    };
    // Calls 表（0.9.34 + 详情）：复选框 | Time | Agent | Session | Tool | Command |
    //                      Decision | Risk | Async L3 | Latency | Reason | Detail | Action
    localizeTable(panel.querySelector('#recent-calls'), [
        '',
        '时间',
        '智能体',
        '会话',
        '工具',
        '命令',
        '决策',
        '风险',
        '异步 L3',
        '延迟',
        '原因',
        '详情',
        '操作'
    ]);
    // Agents 表：Agent Type | Hostname | Sessions | Calls
    localizeTable(panel.querySelector('#agents-panel table'), ['智能体类型', '主机', '会话数', '调用数']);
    // Timeline 表：Time | Allow | Deny
    localizeTable(panel.querySelector('#timeline-panel table'), ['时间', '放行', '拦截']);
    // AgentGate 看板 HTML 经 innerHTML 注入，<script> 不执行，data-i18n 不会自动翻译。
    // 这里按 OpenDesk 的中文用词统一补一遍：筛选栏、Data Flow 页签、存储横幅、
    // 会话流表头等（含 options 和 placeholder）。
    const zhI18n: Record<string, string> = {
        agents: '智能体',
        sessions: '会话',
        toolCalls: '工具调用',
        allow: '放行',
        deny: '拦截',
        avgLatency: '平均延迟',
        storageClear: '清理历史记录',
        recentCalls: '近期调用',
        agentsTab: '智能体',
        timelineTab: '时间线',
        dataFlowTab: '数据流',
        copyRecords: '复制记录',
        copySelected: '复制所选',
        copyCurrentPage: '复制当前页',
        deleteSelected: '删除所选',
        deleteAll: '全部删除',
        cancel: '取消',
        filterDecision: '决策',
        filterAgent: '智能体',
        filterRisk: '风险',
        filterSession: '会话',
        all: '全部',
        apply: '应用',
        reset: '重置',
        resetColWidths: '重置列宽',
        setColDefaults: '设为默认列宽',
        time: '时间',
        agent: '智能体',
        session: '会话',
        tool: '工具',
        command: '命令',
        decision: '决策',
        risk: '风险',
        latency: '延迟',
        reason: '原因',
        action: '操作',
        asyncL3: '异步 L3',
        asyncPending: '分析中',
        agentType: '智能体类型',
        hostname: '主机名',
        sessionsCol: '会话数',
        calls: '调用数',
        flowSession: '会话',
        flowTurns: '轮次',
        flowLlm: 'LLM',
        flowTools: '工具',
        flowErrors: '错误',
        flowProc: '进程',
        flowTokens: 'Token',
        flowDuration: '耗时',
        selectSession: '选择一个会话查看其数据流',
        noSessionSelected: '未选择会话',
        loadingVersions: '正在加载版本...',
        riskLow: '低危',
        riskMedium: '中危',
        riskHigh: '高危',
        riskCritical: '极危',
        noToolCalls: '暂无调用记录',
        viewChain: '查看攻击链'
    };
    panel.querySelectorAll('[data-i18n]').forEach((el) => {
        const key = el.getAttribute('data-i18n') || '';
        const text = zhI18n[key];
        if (text) el.textContent = text;
    });
    panel.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
        if (el.getAttribute('data-i18n-placeholder') === 'sessionIdPlaceholder') {
            el.setAttribute('placeholder', '会话 ID');
        }
    });
}

// ── Templates ────────────────────────────────────────────────────────────────

function connectingHTML(): string {
    return `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;background:var(--ag-bg);color:var(--ag-text-secondary);padding:40px;text-align:center;">
  <div style="font-size:48px;margin-bottom:16px;line-height:1;">🔗</div>
  <h2 style="font-size: var(--fs-xl);font-weight:600;color:var(--ag-text);margin:0 0 8px;">${tr('connecting')}</h2>
  <p style="font-size: var(--fs-base);margin:0 0 24px;color:var(--ag-text-secondary);">${isZh() ? '请确认安全防护服务（AgentGate）已启动（默认端口 9100）；若未安装，请联系管理员' : 'Please ensure the security protection service (AgentGate) is running (default port 9100); contact your administrator if it is not installed'}</p>
  <div id="ag-bridge-error" style="display:none;max-width:400px;margin:0 0 16px;padding:10px 14px;background:var(--ag-danger-bg);border:1px solid var(--ag-danger-border);border-radius:8px;font-size: var(--fs-md);color:var(--ag-red);line-height:1.5;text-align:left;word-break:break-all;white-space:pre-wrap;"></div>
  <button id="ag-retry" style="padding:8px 20px;border-radius:10px;border:none;background:var(--ag-accent);color:#fff;font-size: var(--fs-lg);font-weight:600;cursor:pointer;">${isZh() ? '重新检测' : 'Retry'}</button>
</div>`;
}

function emptyDashboardHTML(): string {
    return `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;background:var(--ag-bg);color:var(--ag-text-secondary);padding:40px;text-align:center;">
  <div style="font-size:64px;margin-bottom:16px;line-height:1;">🛡️</div>
  <h2 style="font-size:18px;font-weight:600;color:var(--ag-text);margin:0 0 8px;">${tr('masterSwitchOff')}</h2>
  <p style="font-size: var(--fs-lg);margin:0;color:var(--ag-text-secondary);line-height:1.6;">${tr('masterSwitchOffHint')}</p>
  <p style="font-size: var(--fs-md);margin-top:20px;color:var(--ag-text-tertiary);">${isZh() ? '切换到「设置」标签页开启总开关' : 'Switch to the Config tab to enable the master switch'}</p>
</div>`;
}

function configHTML(): string {
    return `
<h3 class="ag-section-title">${tr('sectionMoss')}</h3>

<div class="ag-card">
    <div class="ag-toggle-row">
        <div>
            <div class="ag-toggle-row-label">${tr('masterSwitch')}</div>
            <div style="font-size: var(--fs-md);color:var(--ag-text-secondary);margin-top:4px;line-height:1.4;">${tr('masterSwitchDesc')}</div>
        </div>
        <button id="ag-master" class="ag-toggle on" role="switch" aria-checked="true"><span class="ag-toggle-knob"></span></button>
    </div>
</div>

<div class="ag-card">
    <h3 class="ag-section-title" style="margin-top:0;">${tr('llmTitle')}</h3>
    <div class="ag-toggle-row" style="margin-bottom:14px;">
        <span class="ag-toggle-row-label">${tr('llmEnable')}</span>
        <button id="ag-llm-toggle" class="ag-toggle on" role="switch" aria-checked="true"><span class="ag-toggle-knob"></span></button>
    </div>
    <div class="ag-row-2">
        <div class="ag-form-row">
            <label class="ag-label">${tr('llmModel')}</label>
            ${renderDropdownSelect({
                id: 'ag-llm-model',
                label: tr('llmModel'),
                value: '',
                options: [{ value: '', label: tr('llmModelDefault') }]
            })}
        </div>
        <div class="ag-form-row">
            <label class="ag-label">${tr('llmTimeout')} (${tr('llmTimeoutUnit')})</label>
            <input id="ag-llm-timeout" type="number" min="10" max="600" value="300" class="ag-input">
        </div>
    </div>
    <div style="font-size: var(--fs-md);color:var(--ag-text-secondary);margin-top:4px;line-height:1.4;">${tr('llmApplyHint')}</div>
    <div style="margin-top:10px;text-align:right;">
        <button id="ag-llm-apply" class="ag-btn ag-btn-primary ag-btn-sm">${tr('llmApplyBtn')}</button>
    </div>
</div>

<div class="ag-card">
    <h3 class="ag-section-title" style="margin-top:0;">${tr('multiSessionTitle')}</h3>
    <div class="ag-toggle-row">
        <div>
            <span class="ag-toggle-row-label">${tr('multiSessionEnable')}</span>
            <div style="font-size: var(--fs-md);color:var(--ag-text-secondary);margin-top:4px;line-height:1.4;">${tr('multiSessionDesc')}</div>
        </div>
        <button id="ag-multisession-toggle" class="ag-toggle" role="switch" aria-checked="false"><span class="ag-toggle-knob"></span></button>
    </div>
</div>

<div class="ag-card">
    <h3 class="ag-section-title" style="margin-top:0;">${tr('historyRetentionTitle')}</h3>
    <div class="ag-toggle-row">
        <div>
            <span class="ag-toggle-row-label">${tr('historyArchiveEnable')}</span>
            <div style="font-size: var(--fs-md);color:var(--ag-text-secondary);margin-top:4px;line-height:1.4;">${tr('historyArchiveDesc')}</div>
        </div>
        <button id="ag-history-archive-toggle" class="ag-toggle" role="switch" aria-checked="true"><span class="ag-toggle-knob"></span></button>
    </div>
    <div id="ag-history-config" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-top:12px;">
        <label style="font-size:var(--fs-md);color:var(--ag-text-secondary);">${tr('historyMaxRecords')}
            <input id="ag-history-max-records" class="ag-input" type="number" min="1000" max="1000000" step="1000" style="margin-top:4px;width:100%;">
        </label>
        <label style="font-size:var(--fs-md);color:var(--ag-text-secondary);">${tr('archiveMaxMb')}
            <input id="ag-archive-max-mb" class="ag-input" type="number" min="64" max="4096" step="64" style="margin-top:4px;width:100%;">
        </label>
    </div>
    <div id="ag-history-stats" style="margin-top:10px;font-size:var(--fs-md);color:var(--ag-text-secondary);line-height:1.4;">—</div>
    <div id="ag-history-paths" style="margin-top:6px;font-size:var(--fs-md);color:var(--ag-text-tertiary);line-height:1.5;word-break:break-all;">
        <div>${tr('historyDbPath')}: <code id="ag-history-dbpath">-</code></div>
        <div>${tr('historyArchiveDir')}: <code id="ag-history-archivedir">-</code></div>
    </div>
    <div style="margin-top:12px;text-align:right;">
        <button id="ag-history-save" class="ag-btn ag-btn-primary ag-btn-sm">${tr('historySaveBtn')}</button>
    </div>
</div>

<div class="ag-card">
    <h3 class="ag-section-title" style="margin-top:0;">${tr('maliciousSkillTitle')}</h3>
    <div class="ag-toggle-row">
        <div>
            <span class="ag-toggle-row-label">${tr('maliciousSkillEnable')}</span>
            <div style="font-size: var(--fs-md);color:var(--ag-text-secondary);margin-top:4px;line-height:1.4;">${tr('maliciousSkillDesc')}</div>
        </div>
        <button id="ag-malskill-toggle" class="ag-toggle on" role="switch" aria-checked="true"><span class="ag-toggle-knob"></span></button>
    </div>
</div>

<div class="ag-card">
    <h3 class="ag-section-title" style="margin-top:0;">${tr('securityTitle')}</h3>
    <div class="ag-form-row">
        <label class="ag-label">${tr('securityLevel')}</label>
        ${renderDropdownSelect({
            id: 'ag-sec-level',
            label: tr('securityLevel'),
            value: 'medium',
            options: [
                { value: 'low', label: tr('securityLevelLow') },
                { value: 'medium', label: tr('securityLevelMedium') },
                { value: 'high', label: tr('securityLevelHigh') }
            ]
        })}
    </div>
    <div id="ag-sec-desc" style="font-size: var(--fs-md);color:var(--ag-text-secondary);line-height:1.5;"></div>
</div>

<hr class="ag-divider">

<h3 class="ag-section-title">${tr('floatingWindowTitle')}</h3>

<div class="ag-card">
    <div class="ag-toggle-row">
        <div>
            <div class="ag-toggle-row-label">${tr('floatingWindowSwitch')}</div>
            <div style="font-size: var(--fs-md);color:var(--ag-text-secondary);margin-top:4px;line-height:1.4;">${tr('floatingWindowSwitchDesc')}</div>
        </div>
        <button id="ag-floating-toggle" class="ag-toggle" role="switch" aria-checked="false"><span class="ag-toggle-knob"></span></button>
    </div>
    <div class="ag-form-row" style="margin-top:14px;">
        <label class="ag-label">${tr('floatingWindowOpacity')}</label>
        <div style="display:flex;align-items:center;gap:10px;">
            <input id="ag-floating-opacity" type="range" min="0.3" max="1.0" step="0.02" value="0.76" class="ag-range" style="flex:1;">
            <span id="ag-floating-opacity-val" style="font-size: var(--fs-base);color:var(--ag-text-secondary);min-width:36px;">0.76</span>
        </div>
        <div style="font-size: var(--fs-md);color:var(--ag-text-secondary);margin-top:4px;line-height:1.4;">${tr('floatingWindowOpacityDesc')}</div>
    </div>
    <div style="margin-top:12px;text-align:right;">
        <button id="ag-floating-reset" class="ag-btn ag-btn-muted ag-btn-sm">${tr('resetFloatingWindow')}</button>
    </div>
</div>

<hr class="ag-divider">

<h3 class="ag-section-title">${tr('sectionGate')}</h3>

<div class="ag-card">
    <h3 class="ag-section-title" style="margin-top:0;">${tr('storageTitle')}</h3>
    <!-- Radio 选择存储类型 -->
    <div style="display:flex;gap:16px;margin-bottom:12px;">
        <label id="ag-storage-sqlite-label" style="cursor:pointer;display:flex;align-items:center;gap:6px;font-size: var(--fs-lg);">
            <input type="radio" id="ag-storage-sqlite" name="ag-storage-type" value="sqlite" style="accent-color:var(--ag-accent);">
            <span>${tr('storageSqlite')}</span>
            <span id="ag-storage-sqlite-active" class="ag-storage-active-tag" style="display:none;font-size: var(--fs-sm);color:var(--ag-green);font-weight:600;">${tr('storageActive')}</span>
        </label>
        <label id="ag-storage-json-label" style="cursor:pointer;display:flex;align-items:center;gap:6px;font-size: var(--fs-lg);">
            <input type="radio" id="ag-storage-json" name="ag-storage-type" value="json" style="accent-color:var(--ag-accent);">
            <span>${tr('storageJson')}</span>
            <span id="ag-storage-json-active" class="ag-storage-active-tag" style="display:none;font-size: var(--fs-sm);color:var(--ag-green);font-weight:600;">${tr('storageActive')}</span>
        </label>
    </div>
    <!-- SQLite 路径 -->
    <div id="ag-sqlite-path-section" style="margin-bottom:8px;">
        <div style="font-size: var(--fs-md);color:var(--ag-text-secondary);margin-bottom:4px;">${tr('dbPathLabel')}</div>
        <div class="ag-form-row">
            <input id="ag-db" readonly class="ag-input" style="color:var(--ag-text-secondary);">
        </div>
        <div style="display:flex;gap:8px;">
            <button id="ag-db-edit" class="ag-btn ag-btn-ghost ag-btn-sm">${tr('pathEdit')}</button>
            <button id="ag-db-ok" class="ag-btn ag-btn-danger ag-btn-sm" style="display:none;">${tr('pathApply')}</button>
            <button id="ag-db-cancel" class="ag-btn ag-btn-muted ag-btn-sm" style="display:none;">${tr('cancel')}</button>
        </div>
        <div id="ag-db-msg" style="display:none;margin-top:10px;padding:10px;background:var(--ag-danger-bg);border:1px solid var(--ag-danger-border);border-radius:8px;font-size: var(--fs-md);color:var(--ag-red);line-height:1.4;">${tr('pathConfirmMsg')}</div>
    </div>
    <!-- JSON 路径 -->
    <div id="ag-json-path-section" style="display:none;margin-bottom:8px;">
        <div style="font-size: var(--fs-md);color:var(--ag-text-secondary);margin-bottom:4px;">${tr('jsonPathLabel')}</div>
        <div class="ag-form-row">
            <input id="ag-json-dir" readonly class="ag-input" style="color:var(--ag-text-secondary);">
        </div>
        <div style="display:flex;gap:8px;">
            <button id="ag-json-edit" class="ag-btn ag-btn-ghost ag-btn-sm">${tr('pathEdit')}</button>
            <button id="ag-json-ok" class="ag-btn ag-btn-danger ag-btn-sm" style="display:none;">${tr('pathApply')}</button>
            <button id="ag-json-cancel" class="ag-btn ag-btn-muted ag-btn-sm" style="display:none;">${tr('cancel')}</button>
        </div>
        <div id="ag-json-msg" style="display:none;margin-top:10px;padding:10px;background:var(--ag-danger-bg);border:1px solid var(--ag-danger-border);border-radius:8px;font-size: var(--fs-md);color:var(--ag-red);line-height:1.4;">${tr('pathConfirmMsg')}</div>
    </div>
    <!-- 切换存储类型警告 -->
    <div id="ag-storage-switch-msg" style="display:none;margin-top:10px;padding:10px;background:var(--ag-danger-bg);border:1px solid var(--ag-danger-border);border-radius:8px;font-size: var(--fs-md);color:var(--ag-red);line-height:1.4;">
        ${tr('storageSwitchWarning')}
        <button id="ag-storage-switch-ok" class="ag-btn ag-btn-danger ag-btn-sm" style="margin-left:8px;">${tr('pathApply')}</button>
    </div>
    <!-- SQLite 不可用警告 -->
    <div id="ag-sqlite-unavailable-msg" style="display:none;margin-top:10px;padding:10px;background:var(--ag-orange-soft);border:1px solid var(--ag-orange-soft-border);border-radius:8px;font-size: var(--fs-md);color:var(--ag-orange);line-height:1.4;">${tr('storageSqliteUnavailable')}</div>
</div>

<div class="ag-card">
    <h3 class="ag-section-title" style="margin-top:0;">${tr('statusTitle')}</h3>
    <div class="ag-status-grid">
        <div class="ag-status-row"><span class="ag-status-label">${tr('labelMoss')}</span><span class="ag-status-dot ag-status-dot-stopped"></span><span id="ag-moss-st">${tr('statusChecking')}</span><span style="margin-left:8px;font-size: var(--fs-md);" id="ag-moss-addr"></span></div>
        <div class="ag-status-row"><span class="ag-status-label">${tr('labelGate')}</span><span class="ag-status-dot ag-status-dot-stopped"></span><span id="ag-gate-st">${tr('statusChecking')}</span><span style="margin-left:8px;font-size: var(--fs-md);" id="ag-gate-addr"></span></div>
    </div>
    <div id="ag-bridge-error" style="display:none;margin-top:8px;padding:8px 12px;background:var(--ag-danger-bg);border:1px solid var(--ag-danger-border);border-radius:6px;font-size: var(--fs-md);color:var(--ag-red);line-height:1.5;word-break:break-all;white-space:pre-wrap;"></div>
</div>
<div style="margin-top:16px;text-align:center;font-size:var(--fs-md);color:var(--ag-text-tertiary);">Powered by AgentGate</div>`;
}

// ── Widget ───────────────────────────────────────────────────────────────────

class AgentGateEntryWidget extends HTMLElement {
    shadow: ShadowRoot;
    root: HTMLElement;
    _highlightEventId: string | null = null;
    /** 从设置面板进入时的初始子页签（如浮窗「详情」要求直接看实时状态） */
    _initialSubTab: string | null = null;
    _highlightedRowId: string | null = null;
    _currentPage: number = 1;
    _pageSize: number = 20;
    _totalRecords: number = 0;
    _refreshFn: (() => Promise<void>) | null = null;
    _refreshTimer: ReturnType<typeof setInterval> | null = null;
    _refreshRunning = false;
    /** 刷新期间收到的再次刷新请求（不丢弃，本轮结束后立即补跑）。
     *  浮窗点记录会主动 _refreshFn() 来消费高亮 id；旧实现撞上「刷新中」直接
     *  return 丢弃 → 高亮要等下一轮 10 秒定时器才生效（鸿蒙上用户感知 3-4 秒）。 */
    _settingUnsub: (() => void) | null = null;
    _selectedIds: Set<number> = new Set();
    _deleting = false;
    // none=默认浏览模式；delete=多选删除模式；copy=多选复制模式（均显示勾选框列+工具栏）
    _selectMode: 'none' | 'delete' | 'copy' = 'none';
    _copyFormat: 'tsv' | 'json' = 'tsv'; // 复制格式：TSV（可直粘表格）/ JSON（原始字段）
    _copying = false; // 复制进行中（禁用复制按钮，避免并发）
    _currentPageRows: any[] = []; // 当前页原始记录（复制时取数，不依赖 DOM 列宽）
    /** 实时状态表格列宽缓存（列索引 → 像素）；与 _enableColumnResize 内的 saved 是同一引用，
     *  「重置列宽」清空它即可让后续拖动/保存回到默认。 */
    _callsColWidths: Record<string, number> = {};
    /** 「设为默认列宽」保存的重置基准（列索引 → 像素）；为空时回退代码级默认值 */
    _callsColDefaults: Record<string, number> = {};
    /** 列宽拖拽结束后的 click 抑制截止时间（避免拖宽列后误触发表头排序） */
    _callsResizeClickGuard = 0;
    /** 详情抽屉当前展示的记录（复制详情 JSON 时用） */
    _detailRow: any = null;
    /** Escape 关闭详情抽屉的 document 监听只绑一次 */
    _detailEscBound = false;

    constructor() {
        super();
        this.shadow = this.attachShadow({ mode: 'open' });
        this.root = document.createElement('div');
        this.root.className = 'ag-wrap';
        this.shadow.appendChild(this.root);
    }

    connectedCallback() {
        const style = document.createElement('style');
        style.textContent = STYLE + dropdownCss;
        this.shadow.insertBefore(style, this.shadow.firstChild);

        this.dataset.theme = getEffectiveTheme();
        document.addEventListener('opendesk-theme-changed', ((e: CustomEvent) => {
            this.dataset.theme = e.detail?.effective || getEffectiveTheme();
            const dash = this.shadow.querySelector('#ag-dash') as HTMLElement;
            if (dash) injectDashTheme(dash);
        }) as EventListener);

        // Read highlightEventId from the iframe URL —— settingpanel 创建 iframe 时
        // 把它放进 query（application.html?applicationBundleName=agentgate&highlightEventId=xxx），
        // entry 初始化时即可知道"要直接看实时状态"，避免先渲染配置页再切（闪烁）。
        // 兼容旧路径的 hash 写法；query 优先。
        try {
            const search = new URLSearchParams(window.location.search);
            const fromQuery = search.get('highlightEventId');
            if (fromQuery) this._highlightEventId = fromQuery;
            if (search.get('initialTab') === 'dashboard') this._initialSubTab = 'dashboard';
            if (!this._highlightEventId) {
                const match = window.location.hash.match(/highlightEventId=([^&]+)/);
                if (match) this._highlightEventId = decodeURIComponent(match[1]);
            }
        } catch {}

        // Listen for postMessage (when iframe is already cached)
        window.addEventListener('message', ((e: MessageEvent) => {
            // NAVIGATE_TO_DASHBOARD：无论在哪个 tab，都切换到 dashboard
            if (e.data?.type === 'NAVIGATE_TO_DASHBOARD') {
                this._switchToDashboardTab();
            }
            // HIGHLIGHT_EVENT：切换到 dashboard tab 并高亮指定记录
            if (e.data?.type === 'HIGHLIGHT_EVENT') {
                if (e.data.highlightEventId) {
                    this._highlightEventId = e.data.highlightEventId;
                }
                this._switchToDashboardTab();
                // Immediately trigger refresh to show highlight (don't wait for next 10s cycle)
                if (this._refreshFn) this._refreshFn();
            }
            // LOCALE_CHANGED：主窗口通知 locale 变化，重新渲染 UI
            if (e.data?.type === 'LOCALE_CHANGED' && e.data.locale) {
                const newLocale = e.data.locale as string;
                if (newLocale !== _locale) {
                    _locale = newLocale;
                    _localePromise = null;
                    this._init();
                }
            }
        }) as EventListener);

        getLocale().then(() => this._init());
    }

    async _init() {
        // 页签顺序：引擎配置 → 实时状态 → 策略控制台。
        // 「引擎配置」放最左并作为默认页：该页面已迁入设置面板的「安全中心」，
        // 用户从设置入口进来时先看到配置项，而不是实时状态表格。
        //
        // 例外：从浮窗「查看详情」/「详情」/「查看更多」跳转进来时
        //（highlightEventId 已在 URL query/hash 或早到的 postMessage 里，或 URL 带了
        // initialTab=dashboard），直接把「实时状态」设为默认页——否则会先渲染
        // 配置页、等补发消息后才切过去，用户能看到明显的二次跳转闪烁。
        const wantDash = !!this._highlightEventId || this._initialSubTab === 'dashboard';
        this._initialSubTab = null;
        this.root.innerHTML = `
            <div class="ag-tabs">
                <div class="ag-tab${wantDash ? '' : ' active'}" data-tab="config">${tr('tabConfig')}</div>
                <div class="ag-tab${wantDash ? ' active' : ''}" data-tab="dashboard">${tr('tabDashboard')}</div>
                <div class="ag-tab" data-tab="console">${tr('tabConsole')}</div>
            </div>
            <div id="ag-dash" class="ag-panel${wantDash ? '' : ' hidden'}"></div>
            <div id="ag-console" class="ag-panel hidden"></div>
            <div id="ag-conf" class="ag-panel${wantDash ? ' hidden' : ''}"></div>
        `;

        // Tabs
        this.shadow.querySelectorAll('.ag-tab').forEach((t: Element) => {
            const tab = t as HTMLElement;
            tab.addEventListener('click', () => {
                this.shadow.querySelectorAll('.ag-tab').forEach((x) => x.classList.remove('active'));
                tab.classList.add('active');
                const target = tab.dataset.tab;
                (this.shadow.querySelector('#ag-dash') as HTMLElement).classList.toggle(
                    'hidden',
                    target !== 'dashboard'
                );
                (this.shadow.querySelector('#ag-console') as HTMLElement).classList.toggle(
                    'hidden',
                    target !== 'console'
                );
                (this.shadow.querySelector('#ag-conf') as HTMLElement).classList.toggle('hidden', target !== 'config');
                if (target === 'dashboard') this._renderDash();
                if (target === 'console') this._renderConsole();
                if (target === 'config') this._loadModels();
            });
        });

        this._renderDash();
        this._initConf();
    }

    /** 切换到 dashboard tab（供浮窗跳转时调用，不重新 fetch） */
    async _switchToDashboardTab() {
        const tabs = this.shadow.querySelectorAll('.ag-tab');
        tabs.forEach((x) => x.classList.remove('active'));
        const dashTab = this.shadow.querySelector('.ag-tab[data-tab="dashboard"]');
        if (dashTab) dashTab.classList.add('active');
        const dash = this.shadow.querySelector('#ag-dash') as HTMLElement;
        dash.classList.remove('hidden');
        (this.shadow.querySelector('#ag-conf') as HTMLElement).classList.add('hidden');
        // 关键：浮窗跳转详情时也要隐藏策略控制台，否则"先点策略控制台再点详情"会
        // 残留 console panel，导致 dashboard 与 console 同时显示（上实时状态下策略控制台）。
        (this.shadow.querySelector('#ag-console') as HTMLElement)?.classList.add('hidden');

        // 总开关关闭时，正确内容是 emptyDashboardHTML（分行居中布局）。
        // 若此时 panel 残留了之前开总开关时的 dashboard 表格 DOM，children.length
        // 不为 0，下面的守卫会跳过 _renderDash()，导致从浮窗跳转过来时显示残留的、
        // 布局错乱（不换行）的内容。因此总开关关闭时必须强制重渲染。
        let enabled = true;
        try {
            enabled = await (window as any).applicationAPI?.callMainWorld('getEnabled');
        } catch {}
        if (enabled === false) {
            dash.innerHTML = emptyDashboardHTML();
            return;
        }

        // 不调用 _renderDash()，避免和 refresh interval 冲突导致交替清空
        // 仅在 dashboard 未初始化时才首次渲染
        if (!dash.children.length) {
            this._renderDash();
        }
    }

    /** 策略控制台页：内嵌 iframe 加载 AgentMoss /console（浏览器式整页展示，无定制） */
    async _renderConsole() {
        const panel = this.shadow.querySelector('#ag-console') as HTMLElement;
        if (!panel) return;

        // 先检查总开关状态：关闭时与实时状态一致地提示开启总开关，
        // 而不是显示"策略控制台不可用"（那是总开关开启但连不上时的内容）。
        let enabled = true;
        try {
            enabled = await (window as any).applicationAPI?.callMainWorld('getEnabled');
        } catch {}
        if (enabled === false) {
            panel.innerHTML = emptyDashboardHTML();
            return;
        }

        // 总开关已开启，再检测 moss 服务连通性，连通才注入 iframe，否则显示不可用 + 重新加载
        let url: string | null = null;
        let port = 0;
        try {
            const status = await (window as any).applicationAPI?.callMainWorld('getBridgeStatus');
            port = status?.mossPort || 0;
            // 用 bridge 实际分配的 moss 端口拼 iframe URL，并缓存供同步路径使用。
            // 修复：此前 _renderConsole 用 mossConsoleUrlSync()，而 _cachedMossPort 从未被
            // resolveMossConsoleUrl() 赋值（该函数无调用点），导致恒走 FALLBACK_MOSS_PORT(9090)，
            // 当 9090 被其他 agent-moss 实例（如 Python 版）占用时，策略控制台会连错实例。
            if (port > 0) _cachedMossPort = port;
        } catch {
            /* callMainWorld unavailable */
        }
        url = mossConsoleUrlSync();

        const unreachableHTML = () =>
            `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;background:var(--ag-bg);color:var(--ag-text-secondary);padding:40px;text-align:center;">
  <div style="font-size:48px;margin-bottom:16px;line-height:1;">⚠️</div>
  <h2 style="font-size: var(--fs-xl);font-weight:600;color:var(--ag-text);margin:0 0 8px;">${tr('consoleUnreachable')}</h2>
  <p style="font-size: var(--fs-base);margin:0 0 12px;color:var(--ag-text-secondary);max-width:420px;line-height:1.6;">${tr('consoleUnreachableHint')}</p>
  <p style="font-size: var(--fs-md);margin:0 0 24px;color:var(--ag-text-tertiary);word-break:break-all;">${url}</p>
  <button id="ag-console-retry" style="padding:8px 20px;border-radius:10px;border:none;background:var(--ag-accent);color:#fff;font-size: var(--fs-lg);font-weight:600;cursor:pointer;">${tr('consoleRetry')}</button>
</div>`;

        // 校验 moss 服务 /api/v1/health：通才嵌 iframe（避免 iframe 白屏/错误页）
        try {
            const healthUrl = `http://127.0.0.1:${port || FALLBACK_MOSS_PORT}/api/v1/health`;
            const r = await fetch(healthUrl, { signal: AbortSignal.timeout(2000) });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
        } catch {
            panel.innerHTML = unreachableHTML();
            const retry = panel.querySelector('#ag-console-retry');
            retry?.addEventListener('click', () => this._renderConsole());
            return;
        }

        panel.innerHTML = `<iframe id="ag-console-frame" src="${url}" style="width:100%;height:100%;border:0;background:var(--ag-bg);" title="Policy Console"></iframe>`;
    }

    async _renderDash() {
        const panel = this.shadow.querySelector('#ag-dash') as HTMLElement;

        // 检查总开关状态
        let enabled = true;
        try {
            enabled = await (window as any).applicationAPI?.callMainWorld('getEnabled');
        } catch {}
        if (enabled === false) {
            panel.innerHTML = emptyDashboardHTML();
            return;
        }

        // 总开关已开启，尝试连接安全网关服务
        this._connectDash();
    }

    async _connectDash(retry = 0) {
        const panel = this.shadow.querySelector('#ag-dash') as HTMLElement;
        if (retry === 0)
            panel.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--ag-text-secondary);font-size: var(--fs-lg);">${tr('dashboardLoading')}</div>`;

        let healthData: any = null;
        try {
            const healthUrl = `${await resolveBaseUrl()}/api/v1/health`;
            const r = await fetch(healthUrl, { signal: AbortSignal.timeout(2000) });
            if (r.ok) {
                healthData = await r.json();
                this._loadDash(panel, healthData);
                return;
            }
        } catch {}

        if (retry === 0) {
            panel.innerHTML = connectingHTML();
            const btn = this.shadow.querySelector('#ag-retry');
            btn?.addEventListener('click', () => this._connectDash(0));
        }

        // 查询主进程 Bridge 状态，显示具体错误原因
        let bridgeError: string | null = null;
        let bridgeRunning = false;
        let bridgeAvailable = true;
        try {
            const status = await (window as any).applicationAPI?.callMainWorld('getBridgeStatus');
            if (status) {
                bridgeAvailable = status.available !== false;
                bridgeRunning = !!status.running;
                bridgeError = status.lastError || null;
            }
        } catch {
            /* callMainWorld unavailable in some contexts */
        }

        // 若已有错误信息，提前展示给用户
        if (bridgeError) {
            const errBox = panel.querySelector('#ag-bridge-error') as HTMLElement | null;
            if (errBox) {
                errBox.style.display = '';
                errBox.textContent = bridgeError;
            }
        }

        if (!bridgeAvailable && bridgeError) {
            panel.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;background:var(--ag-bg);color:var(--ag-text-secondary);padding:40px;text-align:center;">
  <div style="font-size:48px;margin-bottom:16px;line-height:1;">⚠️</div>
  <h2 style="font-size: var(--fs-xl);font-weight:600;color:var(--ag-text);margin:0 0 8px;">${tr('statusStartFailed')}</h2>
  <div style="max-width:400px;padding:10px 14px;background:var(--ag-danger-bg);border:1px solid var(--ag-danger-border);border-radius:8px;font-size: var(--fs-md);color:var(--ag-red);line-height:1.5;text-align:left;word-break:break-all;white-space:pre-wrap;">${bridgeError}</div>
</div>`;
            return;
        }

        // 若 Bridge 已停止且存在不可恢复的错误，重试耗尽后显示启动失败
        if (!bridgeRunning && bridgeError && retry >= 9) {
            panel.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;background:var(--ag-bg);color:var(--ag-text-secondary);padding:40px;text-align:center;">
  <div style="font-size:48px;margin-bottom:16px;line-height:1;">⚠️</div>
  <h2 style="font-size: var(--fs-xl);font-weight:600;color:var(--ag-text);margin:0 0 8px;">${tr('statusStartFailed')}</h2>
  <div style="max-width:400px;margin:0 0 16px;padding:10px 14px;background:var(--ag-danger-bg);border:1px solid var(--ag-danger-border);border-radius:8px;font-size: var(--fs-md);color:var(--ag-red);line-height:1.5;text-align:left;word-break:break-all;white-space:pre-wrap;">${bridgeError}</div>
  <button id="ag-retry" style="padding:8px 20px;border-radius:10px;border:none;background:var(--ag-accent);color:#fff;font-size: var(--fs-lg);font-weight:600;cursor:pointer;">${isZh() ? '重新检测' : 'Retry'}</button>
</div>`;
            const btn = this.shadow.querySelector('#ag-retry');
            btn?.addEventListener('click', () => this._connectDash(0));
            return;
        }

        if (retry < 9) {
            const h2 = panel.querySelector('h2');
            if (h2) h2.textContent = `${tr('connecting')} (${retry + 1}/10)`;
            setTimeout(() => this._connectDash(retry + 1), retry === 0 ? 500 : 1500);
        } else {
            // 重试耗尽，显示无法连接状态
            panel.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;background:var(--ag-bg);color:var(--ag-text-secondary);padding:40px;text-align:center;">
  <div style="font-size:48px;margin-bottom:16px;line-height:1;">⚠️</div>
  <h2 style="font-size: var(--fs-xl);font-weight:600;color:var(--ag-text);margin:0 0 8px;">${tr('dashboardUnreachable')}</h2>
  <p style="font-size: var(--fs-base);margin:0 0 24px;color:var(--ag-text-secondary);">${isZh() ? '请确认安全防护服务（AgentGate）已启动（默认端口 9100）；若未安装，请联系管理员' : 'Please ensure the security protection service (AgentGate) is running (default port 9100); contact your administrator if it is not installed'}</p>
  <button id="ag-retry" style="padding:8px 20px;border-radius:10px;border:none;background:var(--ag-accent);color:#fff;font-size: var(--fs-lg);font-weight:600;cursor:pointer;">${isZh() ? '重新检测' : 'Retry'}</button>
</div>`;
            const btn = this.shadow.querySelector('#ag-retry');
            btn?.addEventListener('click', () => this._connectDash(0));
        }
    }

    async _loadDash(panel: HTMLElement, healthData?: any) {
        try {
            const base = await resolveBaseUrl();
            // 看板需要全局 token。这里用裸 URL，Authorization 由主进程 webRequest
            // 注入器按「顶层应用窗口」补上；不走 ?token= 302（跨源时 Cookie 带不上）。
            const dashboardUrl = `${base}/dashboard/`;
            const r = await fetch(dashboardUrl, { headers: authHeadersSync() });
            if (r.ok) {
                panel.innerHTML = await r.text();
                // 对齐 Python 看板：调用表新增「详情」列 + 详情抽屉
                this._ensureDetailColumn(panel);
                this._ensureDetailModal(panel);
                injectDashTheme(panel);
                injectDashLocale(panel);

                // dashboard.html 已自带 #ag-pagination 容器，无需重复注入
                // （旧代码在 <table> 内部 insertAfter <tbody> 会产生非法 <div>，导致布局错乱）

                // 注入「删除记录」入口按钮 + 多选工具栏（默认隐藏，进入多选模式才显示）
                this._injectCallsControls(panel);
                // 列宽拖动 + 持久化（table-layout:fixed + 拖拽手柄 + localStorage）
                void this._enableColumnResize(panel);
                // 单元格内容溢出时悬停显示完整内容（事件委托，仅对溢出的 td 显示）
                this._enableCellTooltip(panel);

                // Update footer immediately with health data from _connectDash
                if (healthData) {
                    const footer = panel.querySelector('#footer') as HTMLElement;
                    if (footer) {
                        const gateV = healthData.version || 'N/A';
                        const mossV = healthData.moss_version || 'N/A';
                        const mossS = healthData.moss_status || 'unknown';
                        let mossLabel = mossV === 'N/A' ? 'AgentMoss N/A' : `AgentMoss v${mossV}`;
                        if (mossS === 'healthy') mossLabel += ' ✓';
                        footer.textContent = `AgentGate v${gateV} + ${mossLabel} (TypeScript)`;
                    }
                }

                // Dashboard internal tabs
                panel.querySelectorAll('.tab').forEach((tab) => {
                    (tab as HTMLElement).style.cursor = 'pointer';
                    tab.addEventListener('click', () => {
                        panel.querySelectorAll('.tab').forEach((t) => {
                            (t as HTMLElement).className = 'tab';
                        });
                        (tab as HTMLElement).className = 'tab active';
                        const p = (tab as HTMLElement).dataset.panel;
                        ['calls', 'agents', 'timeline'].forEach((id) => {
                            const el = panel.querySelector('#' + id + '-panel') as HTMLElement;
                            if (el) el.style.display = id === p ? 'block' : 'none';
                        });
                        // 切 tab 后重算「删除记录」按钮显隐（仅 calls + 非多选模式才显示）
                        this._applySelectMode(panel);
                    });
                });

                // Clock
                const clk = panel.querySelector('#clock');
                if (clk) {
                    const tick = () => {
                        clk.textContent = new Date().toLocaleString(isZh() ? 'zh-CN' : 'en-US');
                    };
                    tick();
                    setInterval(tick, 1000);
                }

                // Helper: build HTML rows via DOM fragment to avoid esbuild SSR parsing issues
                const buildRows = (data: any[], renderer: (item: any) => HTMLElement[]) => {
                    const fragment = document.createDocumentFragment();
                    for (const item of data) {
                        const cells = renderer(item);
                        const tr = document.createElement('tr');
                        for (const cell of cells) tr.appendChild(cell);
                        fragment.appendChild(tr);
                    }
                    return fragment;
                };

                const pager = panel.querySelector('#ag-pagination');
                if (pager) {
                    pager.innerHTML = `<div class="page-nav">
                        <button type="button" data-page-prev disabled>${escapeHtml(tr('prevPage'))}</button>
                        <span class="page-info" data-page-label></span>
                        <button type="button" data-page-next disabled>${escapeHtml(tr('nextPage'))}</button>
                    </div>
                    <div class="page-size-group">
                        <span class="page-info" id="ag-page-size-label">${escapeHtml(tr('perPage'))}</span>
                        ${renderDropdownSelect({
                            id: 'ag-page-size',
                            labelId: 'ag-page-size-label',
                            value: String(this._pageSize),
                            options: [10, 20, 50, 100].map((size) => ({ value: String(size), label: String(size) })),
                            compact: true,
                            matchTriggerWidth: false,
                            minPanelWidth: 84,
                            panelAlign: 'end'
                        })}
                    </div>`;
                    bindDropdownSelects(pager);
                }
                const pagePrev = pager?.querySelector<HTMLButtonElement>('[data-page-prev]');
                const pageNext = pager?.querySelector<HTMLButtonElement>('[data-page-next]');
                const pageLabel = pager?.querySelector('[data-page-label]');
                const pageSize = pager?.querySelector<HTMLButtonElement>('#ag-page-size');
                let refreshPagePending = false;
                // 表头排序状态（与 AgentGate 看板一致：默认按时间倒序；
                // 点击表头切换升/降序，切换排序列时从 asc 开始）
                let sortBy = 'called_at';
                let sortDir: 'asc' | 'desc' = 'desc';

                // AgentGate 看板自带的筛选栏脚本不会执行（HTML 经 innerHTML 注入），
                // 这里由 OpenDesk 自己把筛选条件和排序参数接到 /api/v1/tool_calls。
                const filterQuery = (): string => {
                    const params = new URLSearchParams();
                    const selectValue = (sel: string): string => {
                        const el = panel.querySelector(sel) as HTMLSelectElement | null;
                        return el?.value || '';
                    };
                    const decision = selectValue('#filter-decision');
                    const agentType = selectValue('#filter-agent');
                    const riskLevel = selectValue('#filter-risk');
                    const sessionEl = panel.querySelector('#filter-session') as HTMLInputElement | null;
                    const sessionId = (sessionEl?.value || '').trim();
                    if (decision) params.set('decision', decision);
                    if (agentType) params.set('agent_type', agentType);
                    if (riskLevel) params.set('risk_level', riskLevel);
                    if (sessionId) params.set('session_id', sessionId);
                    params.set('sort_by', sortBy);
                    params.set('sort_dir', sortDir);
                    return params.toString();
                };

                const updateSortIndicators = (): void => {
                    panel.querySelectorAll('#recent-calls th.sortable').forEach((thRaw) => {
                        const th = thRaw as HTMLElement;
                        if (th.dataset.sort === sortBy) th.dataset.dir = sortDir;
                        else delete th.dataset.dir;
                    });
                };

                // Stats refresh
                const refresh = async () => {
                    // 并发保护：postMessage（点击高亮）与 10 秒定时器可能重叠。
                    // 但不能像旧实现那样直接丢弃 —— 高亮 id 只在 refresh 内被消费，
                    // 丢弃一次就要等下一轮 10 秒（用户感知 3-4 秒才跳转）。
                    // 改为挂起标记，本轮结束后立即补跑一次。
                    if (this._refreshRunning) {
                        refreshPagePending = true;
                        return;
                    }
                    this._refreshRunning = true;
                    this._refreshFn = refresh;
                    try {
                        const offset = (this._currentPage - 1) * this._pageSize;
                        const _b = baseUrlSync();
                        const _h = authHeadersSync();
                        const filterQs = filterQuery();
                        const filterSuffix = filterQs ? `&${filterQs}` : '';
                        const [tc, tcAll, ag, tl] = await Promise.all([
                            fetch(`${_b}/api/v1/tool_calls?limit=${this._pageSize}&offset=${offset}${filterSuffix}`, {
                                headers: _h
                            }),
                            fetch(`${_b}/api/v1/tool_calls?limit=200`, { headers: _h }),
                            fetch(`${_b}/api/v1/agents`, { headers: _h }),
                            fetch(`${_b}/api/v1/timeline?minutes=60`, { headers: _h })
                        ]);
                        const tcData = await tc.json();
                        // API may return array or {data, total} object
                        let arr = Array.isArray(tcData) ? tcData : Array.isArray(tcData.data) ? tcData.data : [];
                        const tcTotal = Array.isArray(tcData) ? arr.length : (tcData.total ?? arr.length);
                        this._totalRecords = tcTotal;
                        const allJson = await tcAll.json();
                        const allArr = Array.isArray(allJson)
                            ? allJson
                            : Array.isArray(allJson.data)
                              ? allJson.data
                              : [];
                        const allTotal = Array.isArray(allJson) ? allArr.length : (allJson.total ?? allArr.length);
                        const agents = await ag.json().then((r: any) => (Array.isArray(r) ? r : []));
                        const timeline = await tl.json().then((r: any) => (Array.isArray(r) ? r : []));

                        // Agent 筛选下拉：看板脚本不执行，选项由 OpenDesk 自己填；保留当前选择
                        const agentSel = panel.querySelector('#filter-agent') as HTMLSelectElement | null;
                        if (agentSel) {
                            const currentAgent = agentSel.value;
                            const types = Array.from(
                                new Set(agents.map((a: any) => String(a.agent_type || '')).filter(Boolean))
                            ).sort();
                            const existing = Array.from(agentSel.options)
                                .slice(1)
                                .map((o) => o.value);
                            if (types.join('\n') !== existing.join('\n')) {
                                const allLabel = agentSel.options[0]?.textContent || (isZh() ? '全部' : 'All');
                                agentSel.innerHTML =
                                    `<option value="">${escapeHtml(allLabel)}</option>` +
                                    types
                                        .map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`)
                                        .join('');
                                agentSel.value = types.includes(currentAgent) ? currentAgent : '';
                            }
                        }

                        // Stats should reflect ALL records, not just current page
                        const allow = allArr.filter((x: any) => x.decision === 'Allow').length;
                        const deny = allArr.filter((x: any) => x.decision === 'Deny').length;
                        const sessions = new Set(allArr.map((x: any) => x.session_id)).size;

                        const setText = (id: string, v: string) => {
                            const el = panel.querySelector('#' + id);
                            if (el) el.textContent = v;
                        };
                        setText('stat-agents', String(agents.length));
                        // 顶部统计保持全量口径（与 Allow/Deny/风险分布一致），表格分页用筛选后的 tcTotal
                        setText('stat-total', String(allTotal));
                        setText('stat-sessions', String(sessions));
                        setText('stat-allow', String(allow));
                        setText('stat-deny', String(deny));
                        const avg = allArr.length
                            ? Math.round(
                                  allArr.reduce((s: number, x: any) => s + (x.analysis_duration_ms || 0), 0) /
                                      allArr.length
                              )
                            : 0;
                        setText('stat-latency', avg + 'ms');
                        const asyncRows = allArr.filter(
                            (x: any) =>
                                (x.l3_async_decision === 'Allow' || x.l3_async_decision === 'Deny') &&
                                (x.l3_async_duration_ms || 0) > 0
                        );
                        const avgTotal = asyncRows.length
                            ? Math.round(
                                  asyncRows.reduce(
                                      (s: number, x: any) =>
                                          s + (x.analysis_duration_ms || 0) + (x.l3_async_duration_ms || 0),
                                      0
                                  ) / asyncRows.length
                              )
                            : 0;
                        setText(
                            'stat-latency-sub',
                            asyncRows.length
                                ? tr('latencyWithAsync')
                                      .replace('{count}', String(asyncRows.length))
                                      .replace('{total}', avgTotal + 'ms')
                                : tr('latencyNoAsync')
                        );

                        const lv: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0 };
                        allArr.forEach((x: any) => {
                            if (x.risk_level in lv) lv[x.risk_level]++;
                        });
                        const tot = lv.critical + lv.high + lv.medium + lv.low || 1;
                        const rb = panel.querySelector('#risk-bar');
                        const rl = panel.querySelector('#risk-legend');
                        if (rb)
                            rb.innerHTML = `<div style="width:${(lv.critical / tot) * 100}%;background:var(--red)"></div><div style="width:${(lv.high / tot) * 100}%;background:var(--orange)"></div><div style="width:${(lv.medium / tot) * 100}%;background:var(--yellow)"></div><div style="width:${(lv.low / tot) * 100}%;background:var(--muted)"></div>`;
                        if (rl)
                            rl.innerHTML = isZh()
                                ? `<span><span class="risk-dot" style="background:var(--red)"></span>极危 ${lv.critical}</span><span><span class="risk-dot" style="background:var(--orange)"></span>高危 ${lv.high}</span><span><span class="risk-dot" style="background:var(--yellow)"></span>中危 ${lv.medium}</span><span><span class="risk-dot" style="background:var(--muted)"></span>低危 ${lv.low}</span>`
                                : `<span><span class="risk-dot" style="background:var(--red)"></span>Critical ${lv.critical}</span><span><span class="risk-dot" style="background:var(--orange)"></span>High ${lv.high}</span><span><span class="risk-dot" style="background:var(--yellow)"></span>Medium ${lv.medium}</span><span><span class="risk-dot" style="background:var(--muted)"></span>Low ${lv.low}</span>`;

                        // Render recent calls table via DOM manipulation
                        // When highlight request arrives, locate the target event in allArr,
                        // calculate its page, and navigate there. Then render with arr (current page).
                        const newHlId = this._highlightEventId;
                        if (newHlId) {
                            this._highlightedRowId = newHlId;
                            this._highlightEventId = null;
                            // Find target in allArr and jump to its page.
                            // id 类型陷阱：API 返回 number，浮窗经 DOM 属性/postMessage
                            // 传过来的是 string —— 严格相等永远不命中（高亮失效根因）。
                            const targetIdx = allArr.findIndex((x: any) => String(x.id) === String(newHlId));
                            if (targetIdx >= 0) {
                                this._currentPage = Math.floor(targetIdx / this._pageSize) + 1;
                            } else {
                                this._currentPage = 1;
                            }
                            // Re-fetch current page data with the new offset
                            const newOffset = (this._currentPage - 1) * this._pageSize;
                            try {
                                const pageR = await fetch(
                                    `${baseUrlSync()}/api/v1/tool_calls?limit=${this._pageSize}&offset=${newOffset}${filterSuffix}`,
                                    { headers: authHeadersSync() }
                                );
                                const pageData = await pageR.json();
                                arr = Array.isArray(pageData)
                                    ? pageData
                                    : Array.isArray(pageData.data)
                                      ? pageData.data
                                      : [];
                            } catch {}
                        }
                        const hlId = this._highlightedRowId;
                        const displayArr = arr;
                        // 缓存当前页原始记录，供「复制当前页/复制所选」取数（绕过列宽裁剪，拿完整字段）
                        this._currentPageRows = Array.isArray(displayArr) ? displayArr.slice() : [];
                        const tbody = panel.querySelector('#recent-table');
                        if (tbody) {
                            const loc = isZh() ? 'zh-CN' : 'en-US';
                            tbody.innerHTML = '';
                            const rows = buildRows(displayArr, (x: any) => {
                                const tr_cells: HTMLElement[] = [];
                                // Checkbox (multi-select) — 始终渲染该单元格，默认模式下 display:none
                                // （保持 thead/tbody 列数一致，table-layout:fixed 下 nth-child 对齐稳定）
                                const tdCheck = document.createElement('td');
                                tdCheck.className = 'ag-check-cell';
                                const cb = document.createElement('input');
                                cb.type = 'checkbox';
                                cb.className = 'ag-row-check';
                                const rowIdNum = Number(x.id);
                                cb.dataset.id = String(rowIdNum);
                                if (!Number.isNaN(rowIdNum) && this._selectedIds.has(rowIdNum)) cb.checked = true;
                                cb.addEventListener('click', (e) => e.stopPropagation());
                                cb.addEventListener('change', () => {
                                    const id = Number(cb.dataset.id);
                                    if (Number.isNaN(id)) return;
                                    if (cb.checked) this._selectedIds.add(id);
                                    else this._selectedIds.delete(id);
                                    this._updateCallsToolbar(panel);
                                });
                                tdCheck.appendChild(cb);
                                tr_cells.push(tdCheck);
                                // Time
                                const tdTime = document.createElement('td');
                                const timeText = x.called_at
                                    ? new Date(x.called_at + 'Z').toLocaleString(loc, {
                                          month: '2-digit',
                                          day: '2-digit',
                                          hour: '2-digit',
                                          minute: '2-digit',
                                          second: '2-digit'
                                      })
                                    : '-';
                                tdTime.textContent = timeText;
                                tr_cells.push(tdTime);
                                // Agent type
                                const tdAgent = document.createElement('td');
                                tdAgent.textContent = x.agent_type || '-';
                                tr_cells.push(tdAgent);
                                // Session
                                const tdSession = document.createElement('td');
                                tdSession.textContent = x.session_id || '-';
                                tr_cells.push(tdSession);
                                // Tool —— AgentGate 0.9.19 的表头第 5 列（Time/Agent/Session 之后、Command 之前）。
                                // 少这一格会让后面所有列整体左移一位（风险列显示延迟数据等）。
                                const tdTool = document.createElement('td');
                                tdTool.textContent = x.tool_name || '-';
                                tr_cells.push(tdTool);
                                // Command
                                const tdCmd = document.createElement('td');
                                const codeEl = document.createElement('code');
                                const cmdText = x.command || x.action_detail || '-';
                                codeEl.textContent = cmdText;
                                tdCmd.appendChild(codeEl);
                                tr_cells.push(tdCmd);
                                // Decision badge
                                const tdDecision = document.createElement('td');
                                const badge = document.createElement('span');
                                badge.className = 'badge ' + (x.decision === 'Allow' ? 'badge-allow' : 'badge-deny');
                                badge.textContent = isZh() ? (x.decision === 'Allow' ? '放行' : '拦截') : x.decision;
                                tdDecision.appendChild(badge);
                                tr_cells.push(tdDecision);
                                // Risk level：与 Python 看板一致用徽章展示
                                const tdRisk = document.createElement('td');
                                const riskZh: Record<string, string> = {
                                    critical: '极危',
                                    high: '高危',
                                    medium: '中危',
                                    low: '低危'
                                };
                                if (x.risk_level) {
                                    const riskBadge = document.createElement('span');
                                    riskBadge.className = `badge badge-${x.risk_level}`;
                                    riskBadge.textContent = isZh()
                                        ? riskZh[x.risk_level] || x.risk_level
                                        : x.risk_level;
                                    tdRisk.appendChild(riskBadge);
                                } else {
                                    tdRisk.textContent = '-';
                                }
                                tr_cells.push(tdRisk);
                                // Async L3：异步审计结果（仅展示，不改变实时 Decision）
                                const tdAsyncL3 = document.createElement('td');
                                if (x.l3_async_decision) {
                                    const asyncBadge = document.createElement('span');
                                    asyncBadge.className =
                                        'badge ' +
                                        (x.l3_async_decision === 'Deny'
                                            ? 'badge-deny'
                                            : x.l3_async_decision === 'Allow'
                                              ? 'badge-allow'
                                              : 'badge-medium');
                                    asyncBadge.textContent = String(x.l3_async_decision);
                                    tdAsyncL3.appendChild(asyncBadge);
                                } else if (x.l3_async_id) {
                                    const pending = document.createElement('span');
                                    pending.className = 'badge badge-medium';
                                    pending.textContent = tr('asyncPending');
                                    tdAsyncL3.appendChild(pending);
                                } else {
                                    tdAsyncL3.textContent = '-';
                                }
                                tr_cells.push(tdAsyncL3);
                                // Latency：实时 L1/L2 + 异步 L3 耗时（未完成显示 …）
                                const tdLatency = document.createElement('td');
                                const asyncLatency = x.l3_async_duration_ms
                                    ? ` (异步L3 ${(x.l3_async_duration_ms / 1000).toFixed(1)}s)`
                                    : x.l3_async_id && !x.l3_async_decision
                                      ? ' (异步L3 …)'
                                      : '';
                                tdLatency.textContent = Math.round(x.analysis_duration_ms || 0) + 'ms' + asyncLatency;
                                tr_cells.push(tdLatency);
                                // Reason：与 Python 看板一致，前面带 Source/精确层号/降级/证据徽标；
                                // 异步 L3 完成后显示异步结论（仅审计），避免停留在“分析中”。
                                const tdReason = document.createElement('td');
                                tdReason.className = 'reason-cell';
                                const reasonText = x.l3_async_decision
                                    ? `异步 L3（仅审计）：${x.l3_async_reason || x.reason || '-'}`
                                    : x.reason || '-';
                                tdReason.title = reasonText;
                                tdReason.innerHTML = `${this._evidenceBadges(x)}${this._statusBadges(x)}${escapeHtml(reasonText)}`;
                                tr_cells.push(tdReason);
                                // Detail：打开单条调用的完整判定依据抽屉
                                const tdDetail = document.createElement('td');
                                tdDetail.className = 'ag-detail-cell';
                                const detailLink = document.createElement('a');
                                detailLink.href = '#';
                                detailLink.className = 'ag-detail-link';
                                detailLink.textContent = tr('detail');
                                detailLink.addEventListener('click', (e) => {
                                    e.preventDefault();
                                    this._openDetailModal(panel, x);
                                });
                                tdDetail.appendChild(detailLink);
                                tr_cells.push(tdDetail);
                                // Action: 组合式攻击链（仅 Deny 且带结构化图时显示）
                                const tdAction = document.createElement('td');
                                if (this._parseChainGraph(x)) {
                                    const chainBtn = document.createElement('button');
                                    chainBtn.className = 'ag-chain-btn';
                                    chainBtn.textContent = isZh() ? '查看攻击链' : 'View Chain';
                                    chainBtn.addEventListener('click', (e) => {
                                        e.stopPropagation();
                                        this._openChainModal(panel, x);
                                    });
                                    tdAction.appendChild(chainBtn);
                                }
                                tr_cells.push(tdAction);
                                return tr_cells;
                            });
                            // Set data-event-id and highlight class on each row
                            for (let i = 0; i < displayArr.length; i++) {
                                const row = rows.children[i] as HTMLElement;
                                if (row) {
                                    row.setAttribute('data-event-id', displayArr[i].id || '');
                                    // id 可能是 number（API）而 hlId 是 string（DOM 属性
                                    // / postMessage），统一转字符串再比较
                                    if (hlId && String(displayArr[i].id) === String(hlId)) {
                                        row.classList.add('ag-highlight-row');
                                    }
                                }
                            }
                            tbody.appendChild(rows);

                            // 同步勾选框列显隐（行重建后，新 td 需按当前模式设置 display）
                            this._applySelectMode(panel);

                            // Scroll highlighted row into view (only on first highlight render)
                            if (newHlId) {
                                const hlRow = tbody.querySelector(`tr[data-event-id="${newHlId}"]`);
                                if (hlRow) hlRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            }
                            // If the highlighted row is not on the current page, clear it
                            // （同样按字符串比较：id 来自 API 是 number）
                            if (
                                this._highlightedRowId &&
                                !arr.find((x: any) => String(x.id) === String(this._highlightedRowId))
                            ) {
                                this._highlightedRowId = null;
                            }
                        }

                        const totalPages = Math.max(1, Math.ceil(this._totalRecords / this._pageSize));
                        if (pagePrev && pageNext && pageLabel) {
                            pagePrev.disabled = this._currentPage <= 1;
                            pageNext.disabled = this._currentPage >= totalPages;
                            pageLabel.textContent = tr('pageInfo')
                                .replace('{page}', String(this._currentPage))
                                .replace('{total}', String(totalPages))
                                .replace('{count}', String(this._totalRecords));
                        }
                        const at = panel.querySelector('#agents-table');
                        if (at) {
                            at.innerHTML = '';
                            at.appendChild(
                                buildRows(agents, (a: any) => {
                                    const cells: HTMLElement[] = [];
                                    const td1 = document.createElement('td');
                                    td1.textContent = a.agent_type;
                                    cells.push(td1);
                                    const td2 = document.createElement('td');
                                    td2.textContent = a.hostname;
                                    cells.push(td2);
                                    const td3 = document.createElement('td');
                                    td3.textContent = String(a.session_count);
                                    cells.push(td3);
                                    const td4 = document.createElement('td');
                                    td4.textContent = String(a.call_count);
                                    cells.push(td4);
                                    return cells;
                                })
                            );
                        }
                        const tt = panel.querySelector('#timeline-table');
                        if (tt) {
                            tt.innerHTML = '';
                            tt.appendChild(
                                buildRows(timeline, (t: any) => {
                                    const cells: HTMLElement[] = [];
                                    const td1 = document.createElement('td');
                                    td1.textContent = t.time;
                                    cells.push(td1);
                                    const td2 = document.createElement('td');
                                    td2.textContent = String(t.allow);
                                    td2.style.color = 'var(--green)';
                                    cells.push(td2);
                                    const td3 = document.createElement('td');
                                    td3.textContent = String(t.deny);
                                    td3.style.color = 'var(--red)';
                                    cells.push(td3);
                                    return cells;
                                })
                            );
                        }

                        // Fetch versions from health API (dashboard.html <script> won't execute via innerHTML)
                        try {
                            const hR = await fetch(`${baseUrlSync()}/api/v1/health`);
                            const hData = await hR.json();
                            const gateV = hData.version || 'N/A';
                            const mossV = hData.moss_version || 'N/A';
                            const mossS = hData.moss_status || 'unknown';
                            const footer = panel.querySelector('#footer') as HTMLElement;
                            if (footer) {
                                let mossLabel = mossV === 'N/A' ? 'AgentMoss N/A' : `AgentMoss v${mossV}`;
                                if (mossS === 'healthy') mossLabel += ' ✓';
                                footer.textContent = `AgentGate v${gateV} + ${mossLabel} (TypeScript)`;
                            }
                        } catch {}
                    } catch {}
                    this._refreshRunning = false;
                    // 刷新期间收到过请求（例如点击高亮/分页）：立即补跑，不再干等 10 秒定时器。
                    // pager?.isConnected：页面已销毁（切走 dashboard）时不补跑。
                    if (refreshPagePending && pager?.isConnected) {
                        refreshPagePending = false;
                        void refresh();
                    }
                };
                const refreshPage = () => {
                    if (this._refreshRunning) refreshPagePending = true;
                    else void refresh();
                };
                // 筛选栏事件：Apply/Reset + 下拉直接生效（会话 ID 支持回车）
                const applyFilters = (): void => {
                    this._currentPage = 1;
                    refreshPage();
                };
                panel.querySelector('#filter-apply')?.addEventListener('click', applyFilters);
                ['#filter-decision', '#filter-agent', '#filter-risk'].forEach((sel) => {
                    panel.querySelector(sel)?.addEventListener('change', applyFilters);
                });
                const filterSessionInput = panel.querySelector('#filter-session') as HTMLInputElement | null;
                filterSessionInput?.addEventListener('keydown', (e: KeyboardEvent) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        applyFilters();
                    }
                });
                panel.querySelector('#filter-reset')?.addEventListener('click', () => {
                    ['#filter-decision', '#filter-agent', '#filter-risk'].forEach((sel) => {
                        const el = panel.querySelector(sel) as HTMLSelectElement | null;
                        if (el) el.value = '';
                    });
                    if (filterSessionInput) filterSessionInput.value = '';
                    applyFilters();
                });
                // 表头点击排序：点击已排序列切换 asc/desc，点击新列按 asc；
                // 拖拽列宽结束后 300ms 内的 click 忽略，避免误触排序。
                panel.querySelectorAll('#recent-calls th.sortable').forEach((thRaw) => {
                    const th = thRaw as HTMLElement;
                    th.addEventListener('click', () => {
                        if (Date.now() < this._callsResizeClickGuard) return;
                        const key = th.dataset.sort;
                        if (!key) return;
                        if (sortBy === key) sortDir = sortDir === 'asc' ? 'desc' : 'asc';
                        else {
                            sortBy = key;
                            sortDir = 'asc';
                        }
                        this._currentPage = 1;
                        updateSortIndicators();
                        refreshPage();
                    });
                });
                updateSortIndicators();
                pagePrev?.addEventListener('click', () => {
                    this._currentPage--;
                    refreshPage();
                });
                pageNext?.addEventListener('click', () => {
                    this._currentPage++;
                    refreshPage();
                });
                pageSize?.addEventListener('change', () => {
                    this._pageSize = Number(pageSize.value);
                    this._currentPage = 1;
                    refreshPage();
                });
                refresh();
                if (this._refreshTimer) clearInterval(this._refreshTimer);
                this._refreshTimer = setInterval(refresh, 10000);
            } else {
                panel.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--ag-text-secondary);">${tr('dashboardLoadFailed')} (${r.status})</div>`;
            }
        } catch {
            panel.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--ag-text-secondary);">${tr('dashboardUnreachable')}</div>`;
        }
    }

    /**
     * 注入删除控制元素：
     *   - 默认浏览模式：把「删除记录」入口按钮塞进顶部 .tabs 行（与 Recent Calls/Agents/Timeline
     *     同一行，右对齐），不单独占一行，避免界面突兀。
     *   - 多选模式：在表格上方生成一行紧凑工具栏（全选/已选计数/删除所选/全部删除/取消），
     *     并显示勾选框列。该行仅在多选模式才存在，默认浏览时不占空间。
     * 表头始终补一列勾选框 th（默认隐藏），保证 table-layout:fixed 下列对齐稳定。
     */
    /** 解析 tool_call 记录里的结构化攻击链图（AgentGate V1: violation_graph JSON 字符串）。 */
    _parseChainGraph(x: any): any | null {
        let g = x && x.violation_graph;
        if (typeof g === 'string') {
            try {
                g = JSON.parse(g);
            } catch {
                return null;
            }
        }
        if (!g || !Array.isArray(g.nodes) || g.nodes.length === 0) return null;
        return g;
    }

    // ── 判定依据：Source / 层号 / 状态徽标（对齐 AgentMoss Python 看板） ─────

    /** 宽松解析 JSON 字段：兼容对象、JSON 字符串和空值。 */
    _parseJsonValue(value: any): any {
        if (value === null || value === undefined || value === '') return null;
        if (typeof value === 'string') {
            try {
                return JSON.parse(value);
            } catch {
                return null;
            }
        }
        return typeof value === 'object' ? value : null;
    }

    _parseMossResponse(row: any): any {
        return this._parseJsonValue(row && row.moss_response) || {};
    }

    _parseLayers(value: any): string[] {
        if (Array.isArray(value)) return value.map((x) => String(x));
        if (typeof value === 'string') {
            try {
                const parsed = JSON.parse(value);
                return Array.isArray(parsed) ? parsed.map((x) => String(x)) : [];
            } catch {
                return [];
            }
        }
        return [];
    }

    _fmtTimeFull(ts: any): string {
        if (!ts) return '-';
        const raw = String(ts);
        const d = new Date(raw.endsWith('Z') ? raw : raw.replace(' ', 'T') + 'Z');
        if (Number.isNaN(d.getTime())) return raw;
        const p = (n: number): string => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(
            d.getMinutes()
        )}:${p(d.getSeconds())}`;
    }

    _riskTypeLabel(type: any): string {
        const t = String(type || '');
        if (!t) return '';
        return t === 'formal_verification' ? tr('formalVerification') : t;
    }

    _srcDegraded(s: string): boolean {
        return (
            s.startsWith('gateway_fail') ||
            s === 'llm_failure_fallback' ||
            s === 'llm_circuit_open' ||
            s === 'llm_budget_skipped'
        );
    }

    _sourceLabel(s: string, decision: any): string {
        if (!s) return '';
        const allow = String(decision) === 'Allow';
        const zh = isZh();
        if (s === 'heuristic') return allow ? (zh ? 'L1 放行' : 'L1 passed') : 'L1';
        if (s === 'logic_rule') return allow ? (zh ? 'L2 放行' : 'L2 passed') : 'L2';
        if (s === 'formal_engine') return allow ? (zh ? 'L2.2 放行' : 'L2.2 passed') : 'L2.2';
        if (s.startsWith('llm')) return allow ? (zh ? 'L3 放行' : 'L3 passed') : 'L3';
        if (s === 'whitelist_bypass') return tr('srcWhitelist');
        if (s === 'customer_policy') return tr('srcPolicy');
        if (s === 'brain_rule') return 'Brain';
        if (s === 'disabled') return tr('srcDisabled');
        // 来源徽标只给用户看"是哪一层判的"，不必暴露内部引擎名
        if (s === 'agent_moss') return zh ? '引擎' : 'Engine';
        if (this._srcDegraded(s)) return allow ? (zh ? '降级放行' : 'Degraded pass') : tr('srcDegraded');
        return s;
    }

    _sourceTitle(s: string, decision: any): string {
        if (!s) return '';
        const allow = String(decision) === 'Allow';
        const zh = isZh();
        if (s === 'heuristic')
            return allow
                ? zh
                    ? 'L1 特征匹配层判定后放行'
                    : 'L1 heuristic layer passed'
                : zh
                  ? 'L1 特征匹配层（命令/敏感路径规则）'
                  : 'L1 heuristic layer (command/sensitive path rules)';
        if (s === 'logic_rule')
            return allow
                ? zh
                    ? 'L2 逻辑规则层判定后放行'
                    : 'L2 logic layer passed'
                : zh
                  ? 'L2 逻辑规则层（意图/读写/授权）'
                  : 'L2 logic layer (intent/read-write/authorization)';
        if (s === 'formal_engine')
            return allow
                ? zh
                    ? 'L2.2 形式化引擎判定后放行'
                    : 'L2.2 formal engine passed'
                : zh
                  ? 'L2.2 形式化引擎（组合链/数据流）'
                  : 'L2.2 formal engine (combo chain/data flow)';
        if (s.startsWith('llm_reasoning'))
            return allow
                ? zh
                    ? 'L3 LLM 语义层判定后放行（取自 reasoning）'
                    : 'L3 LLM semantic layer passed (from reasoning)'
                : zh
                  ? 'L3 LLM 语义层（判定取自 reasoning）'
                  : 'L3 LLM semantic layer (verdict from reasoning)';
        if (s.startsWith('llm'))
            return allow
                ? zh
                    ? 'L3 LLM 语义层判定后放行（不是拦截）'
                    : 'L3 LLM semantic layer passed (not a block)'
                : zh
                  ? 'L3 LLM 语义层'
                  : 'L3 LLM semantic layer';
        if (s === 'whitelist_bypass')
            return zh ? '白名单直接放行（未进入深度分析）' : 'Whitelisted (skipped deep analysis)';
        if (s === 'customer_policy') return zh ? '客户场景策略放行' : 'Customer policy passed';
        if (s === 'brain_rule') return zh ? 'Brain 自学习规则' : 'Brain learned rule';
        if (s === 'disabled') return zh ? '安全检测被整体禁用' : 'Security checks disabled';
        if (s === 'agent_moss') return zh ? '安全分析引擎默认判定' : 'Security analysis engine default verdict';
        if (s.startsWith('gateway_fail'))
            return allow
                ? zh
                    ? '安全分析引擎不可用，网关按 fail-open 放行'
                    : 'Security analysis engine unavailable; gateway failed open'
                : zh
                  ? '安全分析引擎不可用，网关按 fail-closed 拒绝'
                  : 'Security analysis engine unavailable; gateway failed closed';
        if (s === 'llm_failure_fallback')
            return allow
                ? zh
                    ? 'L3 调用失败，按 fail-open 放行'
                    : 'L3 call failed; failed open'
                : zh
                  ? 'L3 调用失败，按 fail-closed 拒绝'
                  : 'L3 call failed; failed closed';
        if (s === 'llm_circuit_open')
            return allow
                ? zh
                    ? 'L3 熔断器打开，按 fail-open 放行'
                    : 'L3 circuit open; failed open'
                : zh
                  ? 'L3 熔断器打开，未发起请求'
                  : 'L3 circuit open; request not sent';
        if (s === 'llm_budget_skipped')
            return allow
                ? zh
                    ? 'L3 prompt 预算不足，跳过并按 fail-open 放行'
                    : 'L3 prompt budget exhausted; skipped and failed open'
                : zh
                  ? 'L3 prompt 预算不足，跳过语义分析'
                  : 'L3 prompt budget exhausted; semantic analysis skipped';
        return s;
    }

    _sourceBadge(row: any, resp?: any): string {
        const r = resp || this._parseMossResponse(row);
        const s = String(r.source || '');
        if (!s) return '';
        let cls = '';
        if (s.startsWith('llm')) cls = ' src-l3';
        else if (s === 'whitelist_bypass') cls = ' src-allow';
        else if (this._srcDegraded(s)) cls = ' src-degraded';
        return `<span class="ag-source-badge${cls}" title="${escapeHtml(
            this._sourceTitle(s, row.decision)
        )}">${escapeHtml(this._sourceLabel(s, row.decision))}</span>`;
    }

    _layerTitle(key: string): string {
        const zh: Record<string, string> = {
            'L1.1': 'L1.1 特征匹配层（命令/敏感路径规则）',
            'L2.1': 'L2.1 逻辑规则层（意图/读写/授权）',
            'L2.2': 'L2.2 形式化引擎（组合链/数据流）',
            'L3.1': 'L3.1 LLM 语义分析层'
        };
        const en: Record<string, string> = {
            'L1.1': 'L1.1 heuristic layer (command/sensitive path rules)',
            'L2.1': 'L2.1 logic layer (intent/read-write/authorization)',
            'L2.2': 'L2.2 formal engine (combo chain/data flow)',
            'L3.1': 'L3.1 LLM semantic layer'
        };
        return (isZh() ? zh : en)[key] || key;
    }

    _layerBadges(row: any): string {
        const layers = this._parseLayers(row && row.violated_layers);
        if (!layers.length) return '';
        return layers
            .map(
                (l) =>
                    `<span class="ag-source-badge" title="${escapeHtml(this._layerTitle(l))}">${escapeHtml(l)}</span>`
            )
            .join('');
    }

    _legacyBadge(label: string, title: string, cls?: string): string {
        return `<span class="ag-source-badge src-legacy${cls || ''}" title="${escapeHtml(
            title
        )}">${escapeHtml(label)}</span>`;
    }

    /** Reason 列前的判定来源/精确层号徽标。 */
    _evidenceBadges(row: any): string {
        const resp = this._parseMossResponse(row);
        const src = String(resp.source || '');
        const reason = String((row && row.reason) || '');
        if (String(row && row.decision) === 'Deny') {
            const layers = this._layerBadges(row);
            if (layers) return layers;
            // 网关/L3 降级类没有业务层号，交给 statusBadges 显示 fail_closed/降级，
            // 避免同一行出现两个“降级”。
            if (this._srcDegraded(src)) return '';
            if (src) return this._sourceBadge(row, resp);
            // 旧记录（AgentMoss 0.17.50 之前）没有 source：能确定的按已知字段推断，
            // 推断标签用虚线 + tooltip 明确标注，不冒充原始 source。
            if (String((row && row.risk_type) || '') === 'service_unavailable' || /unavailable/i.test(reason)) {
                return this._legacyBadge(
                    'fail_closed',
                    isZh()
                        ? '旧记录推断：安全分析引擎不可用，按 fail-closed 拒绝（原记录未返回 source）'
                        : 'Legacy record inferred: analysis engine unavailable; failed closed (no source in original record)',
                    ' src-degraded'
                );
            }
            return this._legacyBadge(
                isZh() ? '历史' : 'Legacy',
                isZh()
                    ? '旧记录（引擎 0.17.50 之前）未返回 source，无法确定判定层'
                    : 'Legacy record (before engine 0.17.50) has no source; layer unknown'
            );
        }
        if (src) return this._sourceBadge(row, resp);
        if (reason.startsWith('安全的只读 bash 命令')) {
            return this._legacyBadge(
                tr('srcWhitelist'),
                isZh()
                    ? '旧记录推断：只读白名单命令（原记录未返回 source）'
                    : 'Legacy record inferred: read-only whitelist command (no source in original record)',
                ' src-allow'
            );
        }
        if (String(resp.l3_outcome || '') === 'ok') {
            return this._legacyBadge(
                isZh() ? 'L3 放行' : 'L3 passed',
                isZh()
                    ? '旧记录推断：L3 返回 ok（原记录未返回 source）'
                    : 'Legacy record inferred: L3 returned ok (no source in original record)',
                ' src-l3'
            );
        }
        if (reason.includes('跳过 LLM 分析')) {
            return this._legacyBadge(
                isZh() ? '只读放行' : 'Read-only pass',
                isZh()
                    ? '旧记录推断：只读操作跳过 L3（原记录未返回 source）'
                    : 'Legacy record inferred: read-only operation skipped L3 (no source in original record)'
            );
        }
        return this._legacyBadge(
            isZh() ? '历史' : 'Legacy',
            isZh()
                ? '旧记录（引擎 0.17.50 之前）未返回 source，无法确定判定层'
                : 'Legacy record (before engine 0.17.50) has no source; layer unknown'
        );
    }

    /** Reason 列前的降级/存储降级/建议确认状态徽标。 */
    _statusBadges(row: any): string {
        const resp = this._parseMossResponse(row);
        let h = '';
        const degraded = Array.isArray(resp.degraded) ? resp.degraded : [];
        const out = String(resp.l3_outcome || '');
        const srcDegraded = this._srcDegraded(String(resp.source || ''));
        const abnormal = ['fail_open', 'fail_closed', 'circuit_open', 'failed_but_blocked'].includes(out);
        if (degraded.length && !srcDegraded && !abnormal) {
            h += `<span class="ag-status-badge" title="${escapeHtml(
                degraded.join('; ')
            )}">${escapeHtml(tr('degradedBadge'))}</span>`;
        }
        if (abnormal) {
            h += `<span class="ag-status-badge" title="${escapeHtml(
                (isZh() ? 'L3 结局：' : 'L3 outcome: ') + out
            )}">${escapeHtml(out)}</span>`;
        }
        if (row && row.storage_degraded) {
            h += `<span class="ag-status-badge" title="${escapeHtml(
                tr('storageDegradedBadge')
            )}">${escapeHtml(tr('storageDegradedBadge'))}</span>`;
        }
        if (resp.ask_recommended) {
            h += `<span class="ag-status-badge ask" title="${escapeHtml(resp.ask_reason || '')}">Ask</span>`;
        }
        return h;
    }

    // ── 单条调用详情抽屉（对齐 AgentMoss Python 看板） ───────────────────

    /** 在 AgentGate 返回的最新表头中补「详情」列（位于 Action 之前）。 */
    _ensureDetailColumn(panel: HTMLElement): void {
        const headRow = panel.querySelector('#recent-calls thead tr');
        if (!headRow) return;
        // 幂等：本方法自己插入的列，或后续 AgentGate TS 看板已自带 Detail 列时都不再补，
        // 避免基线 TS 同步后出现两个「详情」列。
        const hasDetail = Array.from(headRow.querySelectorAll('th')).some(
            (th) =>
                th.classList.contains('ag-detail-th') ||
                th.getAttribute('data-i18n') === 'detail' ||
                /^(detail|详情)$/i.test((th.textContent || '').trim())
        );
        if (hasDetail) return;
        const th = document.createElement('th');
        th.className = 'ag-detail-th';
        th.textContent = tr('detail');
        headRow.insertBefore(th, headRow.lastElementChild);
    }

    _ensureDetailModal(panel: HTMLElement): HTMLElement {
        let modal = panel.querySelector('#ag-detail-modal') as HTMLElement | null;
        if (modal) return modal;
        modal = document.createElement('div');
        modal.id = 'ag-detail-modal';
        modal.className = 'ag-detail-modal';
        modal.innerHTML = `
            <div class="ag-detail-backdrop"></div>
            <div class="ag-detail-box">
                <div class="ag-detail-head">
                    <span class="ag-detail-title"></span>
                    <button type="button" class="ag-detail-close" title="${escapeHtml(tr('close'))}">×</button>
                </div>
                <div class="ag-detail-content"></div>
            </div>`;
        panel.appendChild(modal);
        const close = (): void => this._closeDetailModal(panel);
        modal.querySelector('.ag-detail-close')?.addEventListener('click', close);
        modal.querySelector('.ag-detail-backdrop')?.addEventListener('click', close);
        if (!this._detailEscBound) {
            this._detailEscBound = true;
            document.addEventListener('keydown', (e) => {
                if (e.key !== 'Escape') return;
                const m = this.shadow.querySelector('#ag-detail-modal') as HTMLElement | null;
                if (m) m.classList.remove('show');
            });
        }
        return modal;
    }

    _buildDetailPayload(row: any): any {
        const resp = this._parseMossResponse(row);
        return {
            id: row.id ?? null,
            called_at: this._fmtTimeFull(row.called_at),
            agent_type: row.agent_type ?? null,
            session_id: row.session_id ?? null,
            tool_name: row.tool_name ?? null,
            action_type: row.action_type ?? null,
            command: row.command ?? null,
            action_detail: row.action_detail ?? null,
            description: row.description ?? null,
            cwd: row.cwd ?? null,
            session_cwd: row.session_cwd ?? null,
            os_type: row.os_type ?? null,
            user_prompt: row.user_prompt ?? null,
            decision: row.decision ?? null,
            risk_level: row.risk_level ?? null,
            risk_type: row.risk_type ?? null,
            violated_layers: this._parseLayers(row.violated_layers),
            confidence: row.confidence ?? resp.confidence ?? null,
            analysis_duration_ms: row.analysis_duration_ms ?? null,
            reason: resp.reason || row.reason || '',
            source: resp.source || '',
            l3_outcome: resp.l3_outcome || '',
            // 异步 L3 结果在 tool_calls 顶层列，不在 moss_response 里。
            l3_async_id: row.l3_async_id ?? '',
            l3_async_decision: row.l3_async_decision ?? '',
            l3_async_outcome: row.l3_async_outcome ?? '',
            l3_async_reason: row.l3_async_reason ?? '',
            l3_async_risk_level: row.l3_async_risk_level ?? '',
            l3_async_risk_type: row.l3_async_risk_type ?? '',
            l3_async_duration_ms: row.l3_async_duration_ms ?? null,
            l3_async_completed_at: row.l3_async_completed_at ? this._fmtTimeFull(row.l3_async_completed_at) : null,
            degraded: Array.isArray(resp.degraded) ? resp.degraded : [],
            ask_recommended: !!resp.ask_recommended,
            ask_reason: resp.ask_reason || '',
            action_desc: resp.action_desc || '',
            policy: resp.policy || '',
            storage_degraded: !!row.storage_degraded,
            evidence: Array.isArray(resp.evidence) ? resp.evidence : [],
            moss_response: resp
        };
    }

    _detailVal(v: any): string {
        if (v === null || v === undefined || v === '') {
            return `<span class="detail-empty">${escapeHtml(tr('detailNoData'))}</span>`;
        }
        if (Array.isArray(v)) {
            if (!v.length) return `<span class="detail-empty">${escapeHtml(tr('detailNoData'))}</span>`;
            return escapeHtml(v.join(', '));
        }
        return escapeHtml(String(v));
    }

    _detailPre(v: any): string {
        if (v === null || v === undefined || v === '') {
            return `<span class="detail-empty">${escapeHtml(tr('detailNoData'))}</span>`;
        }
        return escapeHtml(String(v));
    }

    _detailKv(label: string, value: any): string {
        return `<div class="k">${escapeHtml(label)}</div><div class="v">${this._detailVal(value)}</div>`;
    }

    _renderDetail(row: any): string {
        const d = this._buildDetailPayload(row);
        const sections: string[] = [];
        sections.push(
            `<div class="detail-section"><h4>${escapeHtml(tr('detailTitle'))}</h4><div class="detail-kv">` +
                this._detailKv(tr('decision'), d.decision) +
                this._detailKv(tr('riskLabel'), d.risk_level) +
                this._detailKv(tr('typeLabel'), this._riskTypeLabel(d.risk_type)) +
                this._detailKv(tr('detailSource'), d.source) +
                this._detailKv(tr('detailConfidence'), d.confidence) +
                this._detailKv(tr('layersLabel'), d.violated_layers) +
                this._detailKv(tr('detailL3Outcome'), d.l3_outcome) +
                this._detailKv(tr('detailDegraded'), d.degraded) +
                this._detailKv(tr('detailStorageDegraded'), d.storage_degraded ? 'true' : 'false') +
                this._detailKv(tr('detailAsk'), d.ask_recommended ? 'true' : 'false') +
                this._detailKv(tr('detailAskReason'), d.ask_reason) +
                this._detailKv(tr('reason'), d.reason) +
                '</div></div>'
        );

        // 异步 L3：默认关闭；开启后实时响应先返回，结果由 AgentGate 回填。
        // 详情必须单独展示，否则只能看到表格里的一个 badge，排查时看不到原因。
        if (d.l3_async_id || d.l3_async_decision) {
            const asyncDecision = d.l3_async_decision || tr('asyncPending');
            const asyncDuration = d.l3_async_duration_ms ? Math.round(d.l3_async_duration_ms) + 'ms' : '';
            sections.push(
                `<div class="detail-section"><h4>${escapeHtml(tr('detailAsyncL3'))}</h4><div class="detail-kv">` +
                    this._detailKv(tr('detailAsyncTask'), d.l3_async_id) +
                    this._detailKv(tr('detailAsyncDecision'), asyncDecision) +
                    this._detailKv(tr('detailAsyncOutcome'), d.l3_async_outcome) +
                    this._detailKv(tr('detailAsyncRiskLevel'), d.l3_async_risk_level) +
                    this._detailKv(
                        tr('detailAsyncRiskType'),
                        d.l3_async_risk_type ? this._riskTypeLabel(d.l3_async_risk_type) : ''
                    ) +
                    this._detailKv(tr('detailAsyncReason'), d.l3_async_reason) +
                    this._detailKv(tr('detailAsyncDuration'), asyncDuration) +
                    this._detailKv(tr('detailAsyncCompletedAt'), d.l3_async_completed_at) +
                    '</div></div>'
            );
        }

        sections.push(
            `<div class="detail-section"><h4>${escapeHtml(tr('detailAction'))}</h4><div class="detail-kv">` +
                this._detailKv(tr('tool'), d.tool_name) +
                this._detailKv(tr('detailActionType'), d.action_type) +
                this._detailKv(tr('cwd'), d.cwd) +
                this._detailKv(tr('detailSessionCwd'), d.session_cwd) +
                this._detailKv(tr('detailOs'), d.os_type) +
                this._detailKv(tr('detailActionDesc'), d.action_desc) +
                `</div><div class="detail-section"><h4>${escapeHtml(tr('command'))}</h4><pre class="detail-pre">${this._detailPre(
                    d.command
                )}</pre></div>` +
                `<div class="detail-section"><h4>${escapeHtml(
                    tr('detailActionDetail')
                )}</h4><pre class="detail-pre">${this._detailPre(d.action_detail)}</pre></div></div>`
        );

        const ev = Array.isArray(d.evidence) ? d.evidence : [];
        if (ev.length) {
            let eh = `<div class="detail-section"><h4>${escapeHtml(tr('detailEvidence'))}</h4>`;
            ev.forEach((e: any, i: number) => {
                const meta: string[] = [];
                if (e && e.field) meta.push(String(e.field));
                if (e && e.line != null) meta.push(`${tr('detailLine')} ${e.line}`);
                if (e && e.column != null) meta.push(`${tr('detailColumn')} ${e.column}`);
                if (e && e.rule_id) meta.push(`${tr('detailRule')}: ${e.rule_id}`);
                if (e && e.pattern) meta.push(`${tr('detailPattern')}: ${e.pattern}`);
                if (e && e.precision) meta.push(String(e.precision));
                eh += `<div class="detail-kv">${this._detailKv('#' + (i + 1), meta.join(' · '))}</div>`;
                if (e && e.snippet) {
                    eh += `<pre class="detail-pre">${escapeHtml(String(e.snippet))}</pre>`;
                }
            });
            const first = ev[0] || {};
            if (first.scanned_bytes != null || first.truncated != null) {
                eh += `<div class="detail-empty">${escapeHtml(
                    tr('detailScanned') +
                        ': ' +
                        (first.scanned_bytes ?? '-') +
                        ' · ' +
                        tr('detailTruncated') +
                        ': ' +
                        (first.truncated ? 'true' : 'false')
                )}</div>`;
            }
            sections.push(eh + '</div>');
        }

        sections.push(
            `<div class="detail-section"><h4>${escapeHtml(tr('detailContext'))}</h4><div class="detail-kv">` +
                this._detailKv(tr('sessionLabel'), d.session_id) +
                this._detailKv(tr('time'), d.called_at) +
                `</div><div class="detail-section"><h4>${escapeHtml(
                    tr('detailUserPrompt')
                )}</h4><pre class="detail-pre">${this._detailPre(d.user_prompt)}</pre></div></div>`
        );

        sections.push(
            `<div class="detail-section"><h4>${escapeHtml(tr('detailRaw'))}</h4><pre class="detail-pre">${escapeHtml(
                JSON.stringify(d.moss_response, null, 2)
            )}</pre></div>`
        );

        return (
            sections.join('') +
            `<div class="detail-actions"><button type="button" id="ag-detail-copy-json">${escapeHtml(
                tr('detailCopyJson')
            )}</button></div>`
        );
    }

    _openDetailModal(panel: HTMLElement, row: any): void {
        this._detailRow = row;
        const modal = this._ensureDetailModal(panel);
        const title = modal.querySelector('.ag-detail-title');
        if (title) title.textContent = tr('detailTitle');
        const content = modal.querySelector('.ag-detail-content') as HTMLElement | null;
        if (!content) return;
        content.innerHTML = this._renderDetail(row);
        content.querySelector('#ag-detail-copy-json')?.addEventListener('click', () => {
            void this._copyDetailJson(panel);
        });
        modal.classList.add('show');
    }

    _closeDetailModal(panel: HTMLElement): void {
        const modal = panel.querySelector('#ag-detail-modal') as HTMLElement | null;
        if (modal) modal.classList.remove('show');
        this._detailRow = null;
    }

    async _copyDetailJson(panel: HTMLElement): Promise<void> {
        if (!this._detailRow) return;
        try {
            await this._writeClipboard(JSON.stringify(this._buildDetailPayload(this._detailRow), null, 2));
            this._toast(panel, tr('detailCopied'), false);
        } catch (err) {
            this._toast(panel, `${tr('copyFailed')}: ${String(err)}`, true);
        }
    }

    _chainRoleLabel(key: string): string {
        const m: Record<string, string> = {
            source: '敏感数据源',
            carrier: '数据载体',
            sink: '外传点',
            LISTEN: '开据点',
            EXEC: '拿遥控器',
            SCAN: '探路',
            CRED: '偷钥匙',
            EXFIL: '往外搬',
            PERSIST: '赖着不走',
            PRIVESC: '抢 root'
        };
        return m[key] || key || '';
    }

    _escHtml(s: any): string {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    _renderPropertyExpr(g: any): string {
        const expr: any[] = Array.isArray(g.property_expression) ? g.property_expression : [];
        if (!expr.length) return '';
        const parts = expr.map((t: any) => {
            const idx = Array.isArray(t.node_index) ? t.node_index : [t.node_index];
            const nums = idx.map((i: number) => String(i + 1)).join(',');
            const label = this._chainRoleLabel(t.token);
            return `<span class="ag-expr-token"><b>${this._escHtml(t.token)}</b><small>${label ? this._escHtml(label) + ' · ' : ''}节点 ${nums}</small></span>`;
        });
        return '<span class="ag-expr-label">性质表达式</span>' + parts.join('<span class="ag-expr-arrow">→</span>');
    }

    _renderChainSvg(g: any): string {
        const nodes: any[] = g.nodes || [];
        const edges: any[] = g.edges || [];
        const NW = 160,
            NH = 78,
            GX = 48,
            GY = 32,
            PER_ROW = 4;
        const rows = Math.max(1, Math.ceil(nodes.length / PER_ROW));
        const cols = Math.min(nodes.length, PER_ROW);
        const W = 40 + cols * NW + (cols - 1) * GX;
        const H = 40 + rows * NH + (rows - 1) * GY;
        const pos = nodes.map((_: any, i: number) => {
            const r = Math.floor(i / PER_ROW),
                c = i % PER_ROW;
            return { x: 20 + c * (NW + GX), y: 20 + r * (NH + GY) };
        });
        const parts: string[] = [];
        parts.push(
            '<defs><marker id="ag-chain-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6 Z" fill="#8E8E93"/></marker></defs>'
        );
        edges.forEach((e: any) => {
            const a = pos[e.from],
                b = pos[e.to];
            if (!a || !b) return;
            const dash = e.type === 'data' ? ' stroke-dasharray="6 4"' : '';
            let rawLabel = e.label || '';
            if (rawLabel.length > 24) rawLabel = rawLabel.slice(0, 23) + '…';
            const labelText = rawLabel ? '载体: ' + rawLabel : '';
            const sameRow = Math.abs(a.y - b.y) < 1;
            let d: string, lx: number, ly: number;
            if (sameRow) {
                const x1 = a.x + NW,
                    y1 = a.y + NH / 2,
                    x2 = b.x,
                    y2 = b.y + NH / 2;
                d = 'M' + x1 + ' ' + y1 + ' L' + (x2 - 6) + ' ' + y2;
                lx = (x1 + x2) / 2;
                ly = y1 - 7;
            } else {
                const ax = a.x + NW / 2,
                    bx = b.x + NW / 2;
                const midY = (a.y + NH + b.y) / 2;
                d =
                    'M' +
                    ax +
                    ' ' +
                    (a.y + NH) +
                    ' L' +
                    ax +
                    ' ' +
                    midY +
                    ' L' +
                    bx +
                    ' ' +
                    midY +
                    ' L' +
                    bx +
                    ' ' +
                    (b.y - 6);
                lx = (ax + bx) / 2;
                ly = midY - 5;
            }
            parts.push(
                '<path d="' +
                    d +
                    '" fill="none" stroke="#8E8E93" stroke-width="1.5" stroke-linejoin="round"' +
                    dash +
                    ' marker-end="url(#ag-chain-arrow)"/>'
            );
            if (labelText) {
                parts.push(
                    '<text x="' +
                        lx +
                        '" y="' +
                        ly +
                        '" text-anchor="middle" font-size="9" fill="#8E8E93">' +
                        this._escHtml(labelText) +
                        '</text>'
                );
            }
        });
        nodes.forEach((n: any, i: number) => {
            const p = pos[i],
                last = i === nodes.length - 1;
            const witness = !!n.witness || last;
            const stroke = witness ? '#DF4436' : '#D1D1D6';
            // 见证节点用主色红强调，普通节点走中性灰（原语义是红/蓝两色，
            // 批量换色时两头都替换成 #DF4436，退化成了常量）
            const badgeColor = witness ? '#DF4436' : '#8A8580';
            const roleKey = n.role || n.stage || '';
            const roleText = this._chainRoleLabel(roleKey);
            const fullCmd = String(n.action_detail || '');
            const fullTitle = String((n.session_id || '-') + ' #' + n.seq);
            let tip = fullTitle + (roleText ? ' [' + roleText + ']' : '') + '\n' + fullCmd;
            if (n.resources && n.resources.length) tip += '\n资源: ' + n.resources.join(', ');
            parts.push('<g><title>' + this._escHtml(tip) + '</title>');
            parts.push(
                '<rect x="' +
                    p.x +
                    '" y="' +
                    p.y +
                    '" width="' +
                    NW +
                    '" height="' +
                    NH +
                    '" rx="7" fill="#fff" stroke="' +
                    stroke +
                    '" stroke-width="' +
                    (witness ? 2 : 1) +
                    '"/>'
            );
            parts.push(
                '<circle cx="' +
                    (p.x + 13) +
                    '" cy="' +
                    (p.y + 13) +
                    '" r="8" fill="' +
                    badgeColor +
                    '" opacity="0.12"/>'
            );
            parts.push(
                '<text x="' +
                    (p.x + 13) +
                    '" y="' +
                    (p.y + 16) +
                    '" text-anchor="middle" font-size="9" font-weight="700" fill="' +
                    badgeColor +
                    '">' +
                    (i + 1) +
                    '</text>'
            );
            const shortTitle = fullTitle.length > 15 ? fullTitle.slice(0, 14) + '…' : fullTitle;
            parts.push(
                '<text x="' +
                    (p.x + 25) +
                    '" y="' +
                    (p.y + 16) +
                    '" font-size="9" font-weight="700" fill="#1C1917">' +
                    this._escHtml(shortTitle) +
                    '</text>'
            );
            if (roleText) {
                parts.push(
                    '<text x="' +
                        (p.x + NW - 8) +
                        '" y="' +
                        (p.y + 16) +
                        '" text-anchor="end" font-size="7" font-weight="700" fill="' +
                        (witness ? '#DF4436' : '#8A8580') +
                        '">' +
                        this._escHtml(roleText) +
                        '</text>'
                );
            }
            const lines: string[] = [];
            for (let k = 0; k < fullCmd.length && lines.length < 2; k += 22) lines.push(fullCmd.slice(k, k + 22));
            if (fullCmd.length > 44) lines[1] = lines[1].slice(0, 18) + '...';
            lines.forEach((line, li) => {
                parts.push(
                    '<text x="' +
                        (p.x + 8) +
                        '" y="' +
                        (p.y + 34 + li * 12) +
                        '" font-size="9" fill="#444" font-family="monospace">' +
                        this._escHtml(line) +
                        '</text>'
                );
            });
            if (n.resources && n.resources.length) {
                let res = String(n.resources[0]);
                if (res.length > 22) res = '…' + res.slice(-21);
                parts.push(
                    '<text x="' +
                        (p.x + 8) +
                        '" y="' +
                        (p.y + NH - 6) +
                        '" font-size="8" fill="#8E8E93">' +
                        this._escHtml(res) +
                        '</text>'
                );
            }
            if (witness) {
                parts.push(
                    '<text x="' +
                        (p.x + NW - 8) +
                        '" y="' +
                        (p.y + NH - 6) +
                        '" text-anchor="end" font-size="8" font-weight="700" fill="#DF4436">违例见证</text>'
                );
            }
            parts.push('</g>');
        });
        return (
            '<svg xmlns="http://www.w3.org/2000/svg" width="' +
            W +
            '" height="' +
            H +
            '" viewBox="0 0 ' +
            W +
            ' ' +
            H +
            '">' +
            parts.join('') +
            '</svg>'
        );
    }

    _ensureChainModal(panel: HTMLElement): HTMLElement {
        let modal = panel.querySelector('#ag-chain-modal') as HTMLElement | null;
        if (modal) return modal;
        modal = document.createElement('div');
        modal.id = 'ag-chain-modal';
        modal.className = 'ag-chain-modal';
        modal.innerHTML = `
            <div class="ag-chain-backdrop"></div>
            <div class="ag-chain-box">
                <div class="ag-chain-head">
                    <span class="ag-chain-title">组合式攻击链</span>
                    <button class="ag-chain-close" title="关闭">×</button>
                </div>
                <div class="ag-chain-meta"></div>
                <div class="ag-chain-expr"></div>
                <div class="ag-chain-graph"></div>
                <div class="ag-chain-reason"></div>
            </div>`;
        panel.appendChild(modal);
        const close = () => this._closeChainModal(panel);
        modal.querySelector('.ag-chain-close')?.addEventListener('click', close);
        modal.querySelector('.ag-chain-backdrop')?.addEventListener('click', close);
        return modal;
    }

    _openChainModal(panel: HTMLElement, row: any): void {
        const g = this._parseChainGraph(row);
        if (!g) return;
        const modal = this._ensureChainModal(panel);
        const q = (sel: string) => modal.querySelector(sel) as HTMLElement | null;
        const title = q('.ag-chain-title');
        if (title) title.textContent = row.decision === 'Deny' ? '组合式攻击链' : '调用链';
        const meta = q('.ag-chain-meta');
        if (meta) {
            const bits: string[] = [];
            if (row.decision) {
                const color = row.decision === 'Deny' ? 'var(--ag-red,#DF4436)' : 'var(--ag-green,#1F9D66)';
                bits.push(`<span style="font-weight:700;color:${color}">${this._escHtml(row.decision)}</span>`);
            }
            if (g.property_short || g.property_id) {
                const pname = g.property_name ? '（' + g.property_name + '）' : '';
                bits.push(
                    `<span class="ag-chain-property">违反性质：${this._escHtml(g.property_short || '')} · ${this._escHtml(g.property_id || '')}${this._escHtml(pname)}</span>`
                );
            }
            if (row.risk_level) bits.push(`<span>风险：${this._escHtml(row.risk_level)}</span>`);
            if (row.risk_type) bits.push(`<span>类型：${this._escHtml(this._riskTypeLabel(row.risk_type))}</span>`);
            let layers = row.violated_layers;
            if (typeof layers === 'string') {
                try {
                    layers = JSON.parse(layers);
                } catch {
                    layers = [];
                }
            }
            if (Array.isArray(layers) && layers.length) {
                bits.push(`<span>触发层：${this._escHtml(layers.join(', '))}</span>`);
            }
            bits.push(`<span>会话：${this._escHtml(row.session_id || '-')}</span>`);
            meta.innerHTML = bits.join('');
        }
        const expr = q('.ag-chain-expr');
        if (expr) expr.innerHTML = this._renderPropertyExpr(g);
        const graphEl = q('.ag-chain-graph');
        if (graphEl) {
            graphEl.innerHTML =
                this._renderChainSvg(g) +
                '<div class="ag-chain-legend"><span>—— 实线 = 动作时序</span><span>- - 虚线 = 数据流（共享同一文件/载体）</span><span>连线标签 = 共享载体路径</span><span style="color:#DF4436">红框 = 违例见证节点</span><span>① 序号 = 性质表达式对应节点</span></div>';
        }
        const reason = q('.ag-chain-reason');
        if (reason) reason.textContent = row.reason || '';
        modal.classList.add('show');
    }

    _closeChainModal(panel: HTMLElement): void {
        const modal = panel.querySelector('#ag-chain-modal') as HTMLElement | null;
        if (modal) modal.classList.remove('show');
    }

    _injectCallsControls(panel: HTMLElement): void {
        const callsPanel = panel.querySelector('#calls-panel');
        if (!callsPanel) return;
        const tableWrap = callsPanel.querySelector('.table-wrap');
        if (!tableWrap) return;
        const tabs = panel.querySelector('.tabs');

        // ① 默认模式入口：塞进 .tabs 行末尾（右对齐成组），不单独占行
        //    「删除记录」「复制记录」两个入口包进 .ag-tab-actions 容器，容器 margin-left:auto 推到行末
        if (tabs && !tabs.querySelector('#ag-tab-actions')) {
            const actions = document.createElement('div');
            actions.id = 'ag-tab-actions';
            actions.className = 'ag-tab-actions';
            const delBtn = document.createElement('button');
            delBtn.id = 'ag-enter-select';
            delBtn.className = 'ag-tab-action ag-btn-danger';
            delBtn.textContent = tr('deleteRecord');
            const copyBtn = document.createElement('button');
            copyBtn.id = 'ag-enter-copy';
            copyBtn.className = 'ag-tab-action ag-btn-ghost';
            copyBtn.textContent = tr('copyRecord');
            // 「设为默认列宽」：把当前列宽保存为重置基准
            const setDefaultBtn = document.createElement('button');
            setDefaultBtn.id = 'ag-set-col-defaults';
            setDefaultBtn.className = 'ag-tab-action ag-btn-ghost';
            setDefaultBtn.textContent = tr('setColDefaults');
            setDefaultBtn.addEventListener('click', () => this._setCallsColDefaults(panel));
            // 「重置列宽」：恢复表格默认列宽（清除拖动持久化）
            const resetBtn = document.createElement('button');
            resetBtn.id = 'ag-reset-colwidths';
            resetBtn.className = 'ag-tab-action ag-btn-ghost';
            resetBtn.textContent = tr('resetColWidths');
            resetBtn.addEventListener('click', () => this._resetCallsColWidths(panel));
            actions.appendChild(delBtn);
            actions.appendChild(copyBtn);
            actions.appendChild(setDefaultBtn);
            actions.appendChild(resetBtn);
            tabs.appendChild(actions);
        } else if (tabs && !tabs.querySelector('#ag-enter-copy')) {
            // 旧版本只建了 #ag-enter-select 单按钮，补一个 actions 容器把复制入口纳入
            const oldDel = tabs.querySelector('#ag-enter-select');
            const actions = document.createElement('div');
            actions.id = 'ag-tab-actions';
            actions.className = 'ag-tab-actions';
            const copyBtn = document.createElement('button');
            copyBtn.id = 'ag-enter-copy';
            copyBtn.className = 'ag-tab-action ag-btn-ghost';
            copyBtn.textContent = tr('copyRecord');
            const setDefaultBtn = document.createElement('button');
            setDefaultBtn.id = 'ag-set-col-defaults';
            setDefaultBtn.className = 'ag-tab-action ag-btn-ghost';
            setDefaultBtn.textContent = tr('setColDefaults');
            setDefaultBtn.addEventListener('click', () => this._setCallsColDefaults(panel));
            const resetBtn = document.createElement('button');
            resetBtn.id = 'ag-reset-colwidths';
            resetBtn.className = 'ag-tab-action ag-btn-ghost';
            resetBtn.textContent = tr('resetColWidths');
            resetBtn.addEventListener('click', () => this._resetCallsColWidths(panel));
            if (oldDel && oldDel.parentElement === tabs) {
                tabs.insertBefore(actions, oldDel);
                actions.appendChild(oldDel);
                actions.appendChild(copyBtn);
                actions.appendChild(setDefaultBtn);
                actions.appendChild(resetBtn);
            }
        }

        // ② 多选模式工具栏：表格上方一行，仅多选模式才显示（默认 display:none）
        //    全选框不放这里——改放 thead 第一列 th（与每行 checkbox 同列，天然对齐）
        //    工具栏含删除组与复制组两套按钮，由 _applySelectMode 按当前模式切换显隐
        if (!callsPanel.querySelector('#ag-calls-bar')) {
            const bar = document.createElement('div');
            bar.id = 'ag-calls-bar';
            bar.className = 'ag-calls-bar';
            bar.innerHTML = `
                <span id="ag-selected-count" class="ag-selected-count">${tr('selectedCount').replace('{count}', '0')}</span>
                <span id="ag-copy-fmt" class="ag-copy-fmt">
                    <button id="ag-fmt-tsv" class="ag-fmt-btn active">${tr('copyFormatTsv')}</button>
                    <button id="ag-fmt-json" class="ag-fmt-btn">${tr('copyFormatJson')}</button>
                </span>
                <span class="ag-toolbar-spacer"></span>
                <span class="ag-bar-group" data-group="delete">
                    <button id="ag-delete-selected" class="ag-btn-danger" disabled>${tr('deleteSelected')}</button>
                    <button id="ag-delete-all" class="ag-btn-danger">${tr('deleteAll')}</button>
                </span>
                <span class="ag-bar-group" data-group="copy">
                    <button id="ag-copy-selected" class="ag-btn-ghost" disabled>${tr('copySelected')}</button>
                    <button id="ag-copy-page" class="ag-btn-ghost">${tr('copyCurrentPage')}</button>
                </span>
                <button id="ag-exit-select" class="ag-btn-ghost">${tr('cancel')}</button>
            `;
            callsPanel.insertBefore(bar, tableWrap);
        }

        // 给 thead 补一列勾选框表头（默认隐藏，多选模式才显示），内含全选 checkbox。
        // AgentGate 0.9.x 的表头首列自带 `<th class="col-check">`（默认 display:none），
        // 直接复用它，避免再插入一列导致表头/表体 DOM 列索引错位、列宽套错。
        const theadTr = callsPanel.querySelector('thead tr');
        if (theadTr && !theadTr.querySelector('.ag-th-check')) {
            const existingCheck = theadTr.querySelector('th.col-check') as HTMLElement | null;
            if (existingCheck) {
                existingCheck.classList.remove('col-check');
                existingCheck.classList.add('ag-th-check');
                existingCheck.innerHTML = '<input type="checkbox" id="ag-select-all" title="' + tr('selectAll') + '">';
            } else {
                const th = document.createElement('th');
                th.className = 'ag-th-check';
                th.innerHTML = '<input type="checkbox" id="ag-select-all" title="' + tr('selectAll') + '">';
                theadTr.insertBefore(th, theadTr.firstChild);
            }
        } else if (theadTr) {
            // 已存在 th 但可能没 checkbox（旧逻辑建的空 th），补上
            const th = theadTr.querySelector('.ag-th-check');
            if (th && !th.querySelector('#ag-select-all')) {
                th.innerHTML = '<input type="checkbox" id="ag-select-all" title="' + tr('selectAll') + '">';
            }
        }
        this._bindCallsBar(panel);
        this._applySelectMode(panel);
    }

    /** 绑定控制条按钮事件（幂等，重复调用安全） */
    _bindCallsBar(panel: HTMLElement): void {
        const enterSelect = panel.querySelector('#ag-enter-select') as HTMLButtonElement | null;
        const enterCopy = panel.querySelector('#ag-enter-copy') as HTMLButtonElement | null;
        const exitSelect = panel.querySelector('#ag-exit-select') as HTMLButtonElement | null;
        const selectAll = panel.querySelector('#ag-select-all') as HTMLInputElement | null;
        const btnDeleteSel = panel.querySelector('#ag-delete-selected') as HTMLButtonElement | null;
        const btnDeleteAll = panel.querySelector('#ag-delete-all') as HTMLButtonElement | null;
        const btnCopySel = panel.querySelector('#ag-copy-selected') as HTMLButtonElement | null;
        const btnCopyPage = panel.querySelector('#ag-copy-page') as HTMLButtonElement | null;
        const fmtTsv = panel.querySelector('#ag-fmt-tsv') as HTMLButtonElement | null;
        const fmtJson = panel.querySelector('#ag-fmt-json') as HTMLButtonElement | null;
        if (enterSelect && !enterSelect.dataset.agBound) {
            enterSelect.dataset.agBound = '1';
            enterSelect.addEventListener('click', () => this._setSelectMode(panel, 'delete'));
        }
        if (enterCopy && !enterCopy.dataset.agBound) {
            enterCopy.dataset.agBound = '1';
            enterCopy.addEventListener('click', () => this._setSelectMode(panel, 'copy'));
        }
        if (exitSelect && !exitSelect.dataset.agBound) {
            exitSelect.dataset.agBound = '1';
            exitSelect.addEventListener('click', () => this._setSelectMode(panel, 'none'));
        }
        if (selectAll && !selectAll.dataset.agBound) {
            selectAll.dataset.agBound = '1';
            selectAll.addEventListener('change', () => {
                const checked = selectAll.checked;
                const tbody = panel.querySelector('#recent-table');
                if (tbody) {
                    tbody.querySelectorAll('input.ag-row-check').forEach((cb) => {
                        const el = cb as HTMLInputElement;
                        el.checked = checked;
                        const id = Number(el.dataset.id);
                        if (!Number.isNaN(id)) {
                            if (checked) this._selectedIds.add(id);
                            else this._selectedIds.delete(id);
                        }
                    });
                }
                this._updateCallsToolbar(panel);
            });
        }
        if (btnDeleteSel && !btnDeleteSel.dataset.agBound) {
            btnDeleteSel.dataset.agBound = '1';
            btnDeleteSel.addEventListener('click', () => this._deleteSelected(panel));
        }
        if (btnDeleteAll && !btnDeleteAll.dataset.agBound) {
            btnDeleteAll.dataset.agBound = '1';
            btnDeleteAll.addEventListener('click', () => this._deleteAll(panel));
        }
        if (btnCopySel && !btnCopySel.dataset.agBound) {
            btnCopySel.dataset.agBound = '1';
            btnCopySel.addEventListener('click', () => this._copySelected(panel));
        }
        if (btnCopyPage && !btnCopyPage.dataset.agBound) {
            btnCopyPage.dataset.agBound = '1';
            btnCopyPage.addEventListener('click', () => this._copyCurrentPage(panel));
        }
        if (fmtTsv && !fmtTsv.dataset.agBound) {
            fmtTsv.dataset.agBound = '1';
            fmtTsv.addEventListener('click', () => this._setCopyFormat(panel, 'tsv'));
        }
        if (fmtJson && !fmtJson.dataset.agBound) {
            fmtJson.dataset.agBound = '1';
            fmtJson.addEventListener('click', () => this._setCopyFormat(panel, 'json'));
        }
    }

    /** 切换多选模式：'none'=退出 / 'delete'=删除多选 / 'copy'=复制多选 */
    _setSelectMode(panel: HTMLElement, mode: 'none' | 'delete' | 'copy'): void {
        this._selectMode = mode;
        if (mode === 'none') this._selectedIds.clear();
        if (mode === 'copy') this._setCopyFormat(panel, this._copyFormat); // 同步格式按钮选中态
        this._applySelectMode(panel);
        // 重新渲染行以补/收勾选框列单元格
        this._refreshFn?.();
    }

    /** 切换复制格式（TSV/JSON），并同步 segmented control 选中态 */
    _setCopyFormat(panel: HTMLElement, fmt: 'tsv' | 'json'): void {
        this._copyFormat = fmt;
        const tsv = panel.querySelector('#ag-fmt-tsv');
        const json = panel.querySelector('#ag-fmt-json');
        if (tsv) tsv.classList.toggle('active', fmt === 'tsv');
        if (json) json.classList.toggle('active', fmt === 'json');
    }

    /** 当前激活的 dashboard 内部 tab 是否为「近期调用」(calls) */
    _isCallsTabActive(panel: HTMLElement): boolean {
        const activeTab = panel.querySelector('.tab.active') as HTMLElement | null;
        return activeTab?.dataset.panel === 'calls';
    }

    /** 根据 _selectMode 显隐：tabs 行的入口按钮 + 多选工具栏行（含 delete/copy 组切换）+ 勾选框列 */
    _applySelectMode(panel: HTMLElement): void {
        const mode = this._selectMode;
        const isSelect = mode !== 'none';
        const isCalls = this._isCallsTabActive(panel);
        // tabs 行的入口按钮组：多选模式隐藏整组；非多选时仅在 calls tab 显示
        const actions = panel.querySelector('#ag-tab-actions') as HTMLElement | null;
        if (actions) actions.style.display = isSelect ? 'none' : isCalls ? '' : 'none';
        // 多选工具栏行：默认隐藏，多选模式显示
        const bar = panel.querySelector('#ag-calls-bar') as HTMLElement | null;
        if (bar) bar.style.display = isSelect ? '' : 'none';
        // 工具栏内 delete/copy 按钮组 + 格式切换器：按当前模式切换
        const fmtWrap = panel.querySelector('#ag-copy-fmt') as HTMLElement | null;
        if (fmtWrap) fmtWrap.style.display = mode === 'copy' ? '' : 'none';
        panel.querySelectorAll('.ag-bar-group').forEach((g) => {
            const el = g as HTMLElement;
            el.style.display = el.dataset.group === mode ? '' : 'none';
        });
        // 勾选框列：thead th + tbody td
        const thCheck = panel.querySelector('.ag-th-check') as HTMLElement | null;
        if (thCheck) thCheck.style.display = isSelect ? '' : 'none';
        panel.querySelectorAll('.ag-check-cell').forEach((td) => {
            (td as HTMLElement).style.display = isSelect ? '' : 'none';
        });
        this._updateCallsToolbar(panel);
    }

    /** 更新工具栏状态：已选计数、删除/复制按钮 disabled、全选框三态 */
    _updateCallsToolbar(panel: HTMLElement): void {
        const countEl = panel.querySelector('#ag-selected-count');
        if (countEl) countEl.textContent = tr('selectedCount').replace('{count}', String(this._selectedIds.size));
        const btnSel = panel.querySelector('#ag-delete-selected') as HTMLButtonElement | null;
        if (btnSel) btnSel.disabled = this._selectedIds.size === 0 || this._deleting;
        const btnAll = panel.querySelector('#ag-delete-all') as HTMLButtonElement | null;
        if (btnAll) btnAll.disabled = this._deleting;
        // 复制按钮：复制所选需至少选中一条且非复制中；复制当前页仅受复制中状态约束
        const btnCopySel = panel.querySelector('#ag-copy-selected') as HTMLButtonElement | null;
        if (btnCopySel) btnCopySel.disabled = this._selectedIds.size === 0 || this._copying;
        const btnCopyPage = panel.querySelector('#ag-copy-page') as HTMLButtonElement | null;
        if (btnCopyPage) btnCopyPage.disabled = this._copying;
        // 全选框：当前页是否全选
        const selectAll = panel.querySelector('#ag-select-all') as HTMLInputElement | null;
        if (selectAll) {
            const tbody = panel.querySelector('#recent-table');
            const checks = tbody ? Array.from(tbody.querySelectorAll('input.ag-row-check')) : [];
            const visibleIds = checks
                .map((c) => Number((c as HTMLInputElement).dataset.id))
                .filter((n) => !Number.isNaN(n));
            if (visibleIds.length === 0) {
                selectAll.checked = false;
                (selectAll as any).indeterminate = false;
            } else {
                const allSelected = visibleIds.every((id) => this._selectedIds.has(id));
                const someSelected = visibleIds.some((id) => this._selectedIds.has(id));
                selectAll.checked = allSelected;
                (selectAll as any).indeterminate = !allSelected && someSelected;
            }
        }
    }

    /** 删除所选记录（弹确认框 → callMainWorld → refresh） */
    async _deleteSelected(panel: HTMLElement): Promise<void> {
        if (this._deleting || this._selectedIds.size === 0) return;
        const ids = Array.from(this._selectedIds);
        const confirmed = await showConfirmModal({
            icon: 'fa-trash-can',
            iconBg: '#FEF2F2',
            iconColor: '#DC2626',
            title: tr('confirmDeleteTitle'),
            message: tr('confirmDeleteMsg').replace('{count}', String(ids.length)),
            confirmText: tr('deleteSelected'),
            cancelText: tr('cancel'),
            danger: true
        });
        if (!confirmed) return;
        this._deleting = true;
        this._updateCallsToolbar(panel);
        try {
            const deleted = await (window as any).applicationAPI?.call('deleteToolCalls', ids);
            this._selectedIds.clear();
            this._toast(panel, tr('deleteSuccess').replace('{count}', String(deleted ?? 0)), false);
        } catch (err) {
            this._toast(panel, `${tr('deleteFailed')}: ${String(err)}`, true);
        } finally {
            this._deleting = false;
            this._updateCallsToolbar(panel);
            this._refreshFn?.();
        }
    }

    /** 删除全部记录（弹确认框 → callMainWorld deleteAllToolCalls → refresh） */
    async _deleteAll(panel: HTMLElement): Promise<void> {
        if (this._deleting) return;
        const total = this._totalRecords;
        const confirmed = await showConfirmModal({
            icon: 'fa-trash-can',
            iconBg: '#FEF2F2',
            iconColor: '#DC2626',
            title: tr('confirmDeleteTitle'),
            message: tr('confirmDeleteAllMsg').replace('{count}', String(total)),
            confirmText: tr('deleteAll'),
            cancelText: tr('cancel'),
            danger: true
        });
        if (!confirmed) return;
        this._deleting = true;
        this._updateCallsToolbar(panel);
        try {
            const deleted = await (window as any).applicationAPI?.call('deleteAllToolCalls');
            this._selectedIds.clear();
            this._toast(panel, tr('deleteSuccess').replace('{count}', String(deleted ?? 0)), false);
        } catch (err) {
            this._toast(panel, `${tr('deleteFailed')}: ${String(err)}`, true);
        } finally {
            this._deleting = false;
            this._updateCallsToolbar(panel);
            this._refreshFn?.();
        }
    }

    /**
     * 复制所选记录：取当前页数据中 id ∈ _selectedIds 的行 → 按当前格式写剪贴板 → toast
     * （逻辑与 _deleteSelected 平行：复用同一多选模式的选择集，只是动作从删除改为复制）
     */
    async _copySelected(panel: HTMLElement): Promise<void> {
        if (this._copying || this._selectedIds.size === 0) return;
        const want = new Set(this._selectedIds);
        const rows = this._currentPageRows.filter((x: any) => {
            const id = Number(x?.id);
            return !Number.isNaN(id) && want.has(id);
        });
        if (rows.length === 0) {
            this._toast(panel, tr('copyNoneSelected'), true);
            return;
        }
        await this._doCopy(panel, rows, tr('copySuccess').replace('{count}', String(rows.length)));
    }

    /** 复制当前页全部记录：取当前页数据 → 按当前格式写剪贴板 → toast */
    async _copyCurrentPage(panel: HTMLElement): Promise<void> {
        if (this._copying) return;
        const rows = Array.isArray(this._currentPageRows) ? this._currentPageRows.slice() : [];
        if (rows.length === 0) {
            this._toast(panel, tr('copyNoneSelected'), true);
            return;
        }
        await this._doCopy(panel, rows, tr('copySuccessPage').replace('{count}', String(rows.length)));
    }

    /** 把记录数组按 _copyFormat 序列化成文本：TSV（表头+可读文本，可直粘表格）/ JSON（原始字段） */
    _buildCopyPayload(rows: any[], fmt: 'tsv' | 'json'): string {
        const riskZh: Record<string, string> = { critical: '极危', high: '高危', medium: '中危', low: '低危' };
        // TSV：把单元格里的 tab/换行替换为空格，避免破坏列结构
        const cell = (v: any): string => String(v ?? '').replace(/[\t\r\n]+/g, ' ');
        if (fmt === 'json') {
            // JSON：保留原始字段，便于程序处理（决策/风险用原始英文枚举值）。
            // 与 AgentMoss Python 看板一致：reason 优先用 moss_response 的完整版，
            // 并带上 source/action_desc/ask/evidence/storage_degraded。
            return JSON.stringify(
                rows.map((x: any) => {
                    const resp = this._parseMossResponse(x);
                    const chain = this._parseChainGraph(x);
                    return {
                        id: x.id ?? null,
                        called_at: this._fmtTimeFull(x.called_at),
                        agent_type: x.agent_type ?? null,
                        session_id: x.session_id ?? null,
                        tool_name: x.tool_name ?? null,
                        command: x.command ?? null,
                        description: x.description ?? null,
                        cwd: x.cwd ?? null,
                        action_type: x.action_type ?? null,
                        action_detail: x.action_detail ?? null,
                        decision: x.decision ?? null,
                        risk_level: x.risk_level ?? null,
                        risk_type: x.risk_type ?? null,
                        violated_layers: this._parseLayers(x.violated_layers),
                        confidence: x.confidence ?? null,
                        analysis_duration_ms: x.analysis_duration_ms ?? null,
                        reason: resp.reason || x.reason || null,
                        source: resp.source ?? '',
                        action_desc: resp.action_desc ?? '',
                        ask_recommended: !!resp.ask_recommended,
                        ask_reason: resp.ask_reason ?? '',
                        storage_degraded: !!x.storage_degraded,
                        evidence: Array.isArray(resp.evidence) ? resp.evidence : [],
                        session_context: {
                            user_prompt: x.user_prompt ?? null,
                            os_type: x.os_type ?? null,
                            cwd: x.session_cwd ?? null
                        },
                        attack_chain: chain,
                        degraded: Array.isArray(resp.degraded) ? resp.degraded : [],
                        l3_outcome: resp.l3_outcome ?? '',
                        l3_async_id: x.l3_async_id ?? '',
                        l3_async_decision: x.l3_async_decision ?? '',
                        l3_async_outcome: x.l3_async_outcome ?? '',
                        l3_async_reason: x.l3_async_reason ?? '',
                        l3_async_risk_level: x.l3_async_risk_level ?? '',
                        l3_async_risk_type: x.l3_async_risk_type ?? '',
                        l3_async_duration_ms: x.l3_async_duration_ms ?? null,
                        l3_async_completed_at: x.l3_async_completed_at ?? null
                    };
                }),
                null,
                2
            );
        }
        // TSV：表头 + 每行可读文本（与表格显示一致，但内容不因列宽被截断）。
        // 列与 Python 看板一致：时间/智能体/会话/工具/命令/决策/风险/延迟/原因/
        // 风险类型/触发层/动作详情/用户 Prompt/CWD/会话 CWD/OS/降级/L3 结局/
        // 攻击链/来源/建议确认/建议确认原因/动作描述/存储降级/证据/
        // 异步 L3 判定/结局/原因/风险等级/风险类型/耗时/完成时间
        const header = (
            isZh()
                ? [
                      '时间',
                      '智能体',
                      '会话',
                      '工具',
                      '命令',
                      '决策',
                      '风险',
                      '延迟',
                      '原因',
                      '风险类型',
                      '触发层',
                      '动作详情',
                      '用户 Prompt',
                      'CWD',
                      '会话 CWD',
                      'OS',
                      '降级',
                      'L3 结局',
                      '攻击链',
                      '攻击链 JSON',
                      '来源',
                      '建议确认',
                      '建议确认原因',
                      '动作描述',
                      '存储降级',
                      '证据',
                      '异步 L3 判定',
                      '异步 L3 结局',
                      '异步 L3 原因',
                      '异步 L3 风险等级',
                      '异步 L3 风险类型',
                      '异步 L3 耗时',
                      '异步 L3 完成时间'
                  ]
                : [
                      'Time',
                      'Agent',
                      'Session',
                      'Tool',
                      'Command',
                      'Decision',
                      'Risk',
                      'Latency',
                      'Reason',
                      'Risk Type',
                      'Violated Layers',
                      'Action Detail',
                      'User Prompt',
                      'CWD',
                      'Session CWD',
                      'OS',
                      'Degraded',
                      'L3 Outcome',
                      'Attack Chain',
                      'Attack Chain JSON',
                      'Source',
                      'Ask Recommended',
                      'Ask Reason',
                      'Action Desc',
                      'Storage Degraded',
                      'Evidence',
                      'Async L3 Decision',
                      'Async L3 Outcome',
                      'Async L3 Reason',
                      'Async L3 Risk Level',
                      'Async L3 Risk Type',
                      'Async L3 Latency',
                      'Async L3 Completed At'
                  ]
        ).join('\t');
        const lines = rows.map((x: any) => {
            const resp = this._parseMossResponse(x);
            const chain = this._parseChainGraph(x);
            const layers = this._parseLayers(x.violated_layers);
            const degraded = Array.isArray(resp.degraded) ? resp.degraded : [];
            const evidence = Array.isArray(resp.evidence) ? resp.evidence : [];
            return [
                this._fmtTimeFull(x.called_at),
                x.agent_type || '-',
                x.session_id || '-',
                x.tool_name || '-',
                x.command || x.action_detail || '-',
                isZh() ? (x.decision === 'Allow' ? '放行' : '拦截') : x.decision || '-',
                isZh() ? riskZh[x.risk_level] || x.risk_level || '-' : x.risk_level || '-',
                Math.round(x.analysis_duration_ms || 0) + 'ms',
                resp.reason || x.reason || '-',
                x.risk_type || '-',
                layers.length ? layers.join(', ') : '-',
                x.action_detail || '-',
                x.user_prompt || '-',
                x.cwd || '-',
                x.session_cwd || '-',
                x.os_type || '-',
                degraded.length ? degraded.join(', ') : '-',
                resp.l3_outcome || '-',
                chain ? JSON.stringify(chain) : '-',
                chain ? JSON.stringify(chain) : '-',
                resp.source || '-',
                resp.ask_recommended ? 'true' : 'false',
                resp.ask_reason || '-',
                resp.action_desc || '-',
                x.storage_degraded ? 'true' : 'false',
                evidence.length ? JSON.stringify(evidence) : '-',
                x.l3_async_decision || '-',
                x.l3_async_outcome || '-',
                x.l3_async_reason || '-',
                x.l3_async_risk_level || '-',
                x.l3_async_risk_type || '-',
                x.l3_async_duration_ms ? Math.round(x.l3_async_duration_ms) + 'ms' : '-',
                x.l3_async_completed_at ? this._fmtTimeFull(x.l3_async_completed_at) : '-'
            ]
                .map(cell)
                .join('\t');
        });
        return [header, ...lines].join('\n');
    }

    /** 写文本到剪贴板：优先 navigator.clipboard，不可用时回退 execCommand（临时 textarea） */
    async _writeClipboard(text: string): Promise<void> {
        const nav = navigator as any;
        if (nav?.clipboard?.writeText && window.isSecureContext !== false) {
            try {
                await nav.clipboard.writeText(text);
                return;
            } catch {
                // 落到 execCommand 兜底
            }
        }
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        ta.style.pointerEvents = 'none';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        try {
            document.execCommand('copy');
        } finally {
            document.body.removeChild(ta);
        }
    }

    /** 复制执行：锁 _copying → 序列化 → 写剪贴板 → toast（不刷新表格，复制不改数据） */
    async _doCopy(panel: HTMLElement, rows: any[], okMsg: string): Promise<void> {
        this._copying = true;
        this._updateCallsToolbar(panel);
        try {
            const text = this._buildCopyPayload(rows, this._copyFormat);
            await this._writeClipboard(text);
            this._toast(panel, okMsg, false);
        } catch (err) {
            this._toast(panel, `${tr('copyFailed')}: ${String(err)}`, true);
        } finally {
            this._copying = false;
            this._updateCallsToolbar(panel);
        }
    }

    /** 在 dashboard 面板内显示一个短暂的浮动提示 */
    _toast(panel: HTMLElement, text: string, isError: boolean): void {
        const dash = this.shadow.querySelector('#ag-dash') as HTMLElement;
        const host = dash || panel;
        let toast = host.querySelector('#ag-toast') as HTMLElement | null;
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'ag-toast';
            toast.className = 'ag-toast';
            host.appendChild(toast);
        }
        toast.textContent = text;
        toast.classList.toggle('is-error', isError);
        toast.classList.add('ag-toast-show');
        window.clearTimeout((toast as any)._t);
        (toast as any)._t = window.setTimeout(() => toast?.classList.remove('ag-toast-show'), 2600);
    }

    /**
     * 启用 Recent Calls 表格的列宽拖动 + 持久化（幂等，只绑一次）。
     *
     * 持久化优先走主进程设置（OpenDesk gui_config.callsColWidths）：
     * iframe 内的 localStorage 在部分环境写入静默失败（实测拖动后重启即重置），
     * 主进程设置则可靠且可在 setting.json 里查看/迁移。localStorage 仅作回退。
     */
    async _enableColumnResize(panel: HTMLElement): Promise<void> {
        const table = panel.querySelector('#calls-panel table') as HTMLTableElement | null;
        if (!table || table.dataset.agResizeInit) return;
        table.dataset.agResizeInit = '1';
        table.style.tableLayout = 'fixed';
        // localStorage key 带版本号：宽度按列索引存储，列序一旦变化（如 AgentGate
        // 0.9.34 在 Risk 后新增 Async L3 列），旧值就会错位套到别的列上。
        // 换 key 同时按 __layout 版本迁移主进程里的旧列宽，原列宽不丢。
        const KEY = CALLS_COL_WIDTHS_KEY;
        const COL_LAYOUT_VERSION = 2;
        type ColWidthMap = Record<string, number>;
        const normalizeWidths = (raw: unknown): ColWidthMap => {
            if (!raw || typeof raw !== 'object') return {};
            const src = raw as Record<string, unknown>;
            const out: ColWidthMap = {};
            for (const [k, v] of Object.entries(src)) {
                if (k === '__layout') continue;
                const idx = Number(k);
                if (Number.isInteger(idx) && idx >= 0 && typeof v === 'number' && Number.isFinite(v)) {
                    out[String(idx)] = v;
                }
            }
            if (Number(src.__layout) >= COL_LAYOUT_VERSION) return out;
            // 旧布局（AgentGate 0.9.19~0.9.33 + OpenDesk 详情列）DOM th 索引：
            // 0=OpenDesk 复选框 th / 1=AgentGate 隐藏 col-check / 2=Time ... 8=Risk /
            // 9=Latency / 10=Reason / 11=Detail / 12=Action。
            // 新布局：0=复选框 / 1=Time ... 7=Risk / 8=Async L3 / 9=Latency ... 12=Action。
            const migrated: ColWidthMap = {};
            for (let oldIdx = 2; oldIdx <= 8; oldIdx++) {
                const v = out[String(oldIdx)];
                if (v != null) migrated[String(oldIdx - 1)] = v;
            }
            for (let idx = 9; idx <= 12; idx++) {
                const v = out[String(idx)];
                if (v != null) migrated[String(idx)] = v;
            }
            migrated['8'] = DEFAULT_CALLS_COL_WIDTHS['8'];
            return migrated;
        };
        // 「设为默认列宽」保存的重置基准；没有自定义默认值时回退代码级 DEFAULT_CALLS_COL_WIDTHS
        try {
            this._callsColDefaults = JSON.parse(localStorage.getItem(CALLS_COL_DEFAULTS_KEY) || '{}') || {};
        } catch {
            this._callsColDefaults = {};
        }
        // saved 指向实例缓存（与「重置列宽」共用同一对象）：重置时清空它，
        // 下一次渲染/拖动就以空缓存为基础，不会把旧列宽写回去。
        const saved = this._callsColWidths;
        for (const k of Object.keys(saved)) delete saved[k];
        try {
            const localRaw = JSON.parse(localStorage.getItem(KEY) || '{}') || {};
            Object.assign(saved, normalizeWidths(localRaw));
            if (!localRaw || Object.keys(localRaw).length === 0) {
                // 兼容升级前仍留在旧 localStorage key 里的宽度
                const legacyLocal = JSON.parse(localStorage.getItem('agentgate-calls-colwidths-v2') || '{}') || {};
                Object.assign(saved, normalizeWidths(legacyLocal));
            }
        } catch {
            /* localStorage 不可用时保持空 */
        }
        // 主进程设置优先于 localStorage（旧环境迁移/更可靠）
        try {
            const remote = await (window as any).applicationAPI?.callMainWorld('getCallsColWidths');
            if (remote && typeof remote === 'object' && Object.keys(remote).length > 0) {
                Object.assign(saved, normalizeWidths(remote));
            }
        } catch {
            /* 主进程不可用时退回 localStorage */
        }
        saved['__layout'] = COL_LAYOUT_VERSION;
        const ths = Array.from(table.querySelectorAll('thead th'));
        ths.forEach((thRaw, i) => {
            const th = thRaw as HTMLElement;
            if (saved[String(i)] != null) th.style.width = saved[String(i)] + 'px';
            // 勾选框列（i==0）不放 resizer
            if (i === 0) return;
            if (th.querySelector('.ag-col-resizer')) return;
            const resizer = document.createElement('div');
            resizer.className = 'ag-col-resizer';
            // 拖拽表面标记：触摸长按脚本按下即跳过，不显示进度圆环也不触发右键
            resizer.dataset.odNoLongpress = '1';
            th.appendChild(resizer);
            let startX = 0;
            let startW = 0;
            const persist = () => {
                saved[String(i)] = th.offsetWidth;
                try {
                    localStorage.setItem(KEY, JSON.stringify(saved));
                } catch {}
                // 主进程设置（setting.json 的 gui_config.callsColWidths）——可靠持久化
                try {
                    void (window as any).applicationAPI
                        ?.callMainWorld('setCallsColWidths', { ...saved })
                        ?.catch?.(() => undefined);
                } catch {
                    /* 保存失败不影响拖动本身 */
                }
            };
            // 拖拽实现：**mouse 事件为主**。
            // 历史教训（2026-11 实测）：改为 pointer 事件后，Electron + WSLg 下
            // hover 能把把手变蓝（CSS :hover 正常），但按下后的 pointermove 不派发/
            // 被全局手势处理器吞掉，表现为"拖不动、光标也不变"；而 2026-07 的
            // mousedown/mousemove 实现在同环境可用。故回到 mouse 事件。
            resizer.addEventListener('mousedown', (e: MouseEvent) => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                startX = e.clientX;
                startW = th.offsetWidth;
                resizer.classList.add('ag-dragging');
                const onMove = (ev: MouseEvent) => {
                    const w = Math.max(60, startW + (ev.clientX - startX));
                    th.style.width = w + 'px';
                };
                const onUp = () => {
                    document.removeEventListener('mousemove', onMove);
                    document.removeEventListener('mouseup', onUp);
                    resizer.classList.remove('ag-dragging');
                    this._callsResizeClickGuard = Date.now() + 300;
                    persist();
                };
                document.addEventListener('mousemove', onMove);
                document.addEventListener('mouseup', onUp);
            });
            // 触摸屏补充：touch 场景不派发 mousemove
            resizer.addEventListener(
                'touchstart',
                (e: TouchEvent) => {
                    const t = e.touches[0];
                    if (!t) return;
                    e.preventDefault();
                    e.stopPropagation();
                    startX = t.clientX;
                    startW = th.offsetWidth;
                    resizer.classList.add('ag-dragging');
                    const onMove = (ev: TouchEvent) => {
                        const tt = ev.touches[0];
                        if (!tt) return;
                        const w = Math.max(60, startW + (tt.clientX - startX));
                        th.style.width = w + 'px';
                    };
                    const onEnd = () => {
                        document.removeEventListener('touchmove', onMove);
                        document.removeEventListener('touchend', onEnd);
                        document.removeEventListener('touchcancel', onEnd);
                        resizer.classList.remove('ag-dragging');
                        this._callsResizeClickGuard = Date.now() + 300;
                        persist();
                    };
                    document.addEventListener('touchmove', onMove, { passive: false });
                    document.addEventListener('touchend', onEnd);
                    document.addEventListener('touchcancel', onEnd);
                },
                { passive: false }
            );
        });
    }

    /**
     * 恢复默认列宽：把实例缓存设回 DEFAULT_CALLS_COL_WIDTHS，持久化覆盖为默认值，
     * 并按默认值设置表头内联宽度。
     *
     * ⚠️ 不采用"清空存储 + 清内联样式让 CSS 兜底"的做法（2026-11 实测：清空后
     * 列宽错乱）——显式设置默认值最可靠，与表格当前渲染的列宽完全一致。
     */
    /** 把当前列宽保存为「重置列宽」的默认基准（对应 Python 看板「设为默认列宽」）。 */
    _setCallsColDefaults(panel: HTMLElement): void {
        const table = panel.querySelector('#calls-panel table') as HTMLTableElement | null;
        if (!table) return;
        const widths: Record<string, number> = {};
        table.querySelectorAll('thead th').forEach((thRaw, i) => {
            const th = thRaw as HTMLElement;
            const w = parseInt(th.style.width, 10) || th.offsetWidth;
            if (w) widths[String(i)] = w;
        });
        widths['__layout'] = 2;
        this._callsColDefaults = widths;
        try {
            localStorage.setItem(CALLS_COL_DEFAULTS_KEY, JSON.stringify(widths));
        } catch {
            /* localStorage 不可用时仅本次进程内有效 */
        }
        this._toast(panel, tr('setColDefaultsDone'), false);
    }

    _resetCallsColWidths(panel: HTMLElement): void {
        // 优先用「设为默认列宽」保存的基准；没有时回退代码级默认值
        const defaults = Object.keys(this._callsColDefaults).length ? this._callsColDefaults : DEFAULT_CALLS_COL_WIDTHS;
        // 1) 缓存重置为默认值（saved 与实例缓存同一引用）
        for (const k of Object.keys(this._callsColWidths)) delete this._callsColWidths[k];
        Object.assign(this._callsColWidths, defaults);
        this._callsColWidths['__layout'] = 2;
        // 2) 持久化覆盖为默认值（localStorage + 主进程 setting.json）
        try {
            localStorage.setItem(CALLS_COL_WIDTHS_KEY, JSON.stringify(this._callsColWidths));
        } catch {
            /* ignore */
        }
        try {
            void (window as any).applicationAPI
                ?.callMainWorld('setCallsColWidths', { ...this._callsColWidths })
                ?.catch?.(() => undefined);
        } catch {
            /* 主进程不可用时仅本地 */
        }
        // 3) 立即应用默认宽度（显式内联，不依赖 CSS 兜底）
        const table = panel.querySelector('#calls-panel table');
        table?.querySelectorAll('thead th').forEach((th, i) => {
            const w = defaults[String(i)];
            (th as HTMLElement).style.width = w ? w + 'px' : '';
        });
        this._toast(panel, tr('resetColWidthsDone'), false);
    }

    /**
     * 单元格内容溢出时悬停显示完整内容（自定义 tooltip）。
     * 事件委托在 calls-panel 上，mouseover 命中 td 时检查 scrollWidth > clientWidth，
     * 仅当文本被省略号截断时才显示 tooltip（含换行，长 reason 友好）。
     */
    _enableCellTooltip(panel: HTMLElement): void {
        const callsPanel = panel.querySelector('#calls-panel') as HTMLElement | null;
        if (!callsPanel || callsPanel.dataset.agTooltipInit) return;
        callsPanel.dataset.agTooltipInit = '1';
        let tooltip: HTMLElement | null = null;
        let hideTimer: ReturnType<typeof setTimeout> | null = null;
        // tooltip 挂到 document.body（脱离 .ag-panel 这个 overflow:auto 滚动容器），
        // 避免 fixed 元素撑高滚动容器 scrollHeight 导致表格点击/滚动时被强制滚到底部。
        // 样式全内联，不依赖 shadow CSS（节点已移出 shadow 树）。
        const getTooltip = (): HTMLElement => {
            if (!tooltip) {
                tooltip = document.createElement('div');
                Object.assign(tooltip.style, {
                    position: 'fixed',
                    zIndex: '2147483647',
                    maxWidth: '520px',
                    background: isDark() ? '#2A2623' : '#FFFFFF',
                    color: isDark() ? '#f5f5f7' : '#1C1917',
                    border: isDark() ? '1px solid rgba(255,255,255,.14)' : '1px solid rgba(0,0,0,.10)',
                    borderRadius: '8px',
                    padding: '8px 12px',
                    fontSize: '12px',
                    lineHeight: '1.5',
                    boxShadow: '0 4px 16px rgba(0,0,0,.18)',
                    pointerEvents: 'none',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    display: 'none'
                });
                document.body.appendChild(tooltip);
            }
            return tooltip;
        };
        const show = (text: string, x: number, y: number) => {
            const t = getTooltip();
            t.textContent = text;
            t.style.display = 'block';
            // 定位：鼠标右下，溢出视口则翻转（position:fixed 用视口坐标）
            const tw = t.offsetWidth;
            const th = t.offsetHeight;
            const vw = window.innerWidth;
            const vh = window.innerHeight;
            let left = x + 14;
            let top = y + 18;
            if (left + tw > vw - 8) left = Math.max(8, x - tw - 14);
            if (top + th > vh - 8) top = Math.max(8, y - th - 14);
            t.style.left = left + 'px';
            t.style.top = top + 'px';
        };
        const hide = () => {
            if (tooltip) tooltip.style.display = 'none';
        };
        callsPanel.addEventListener('mouseover', (e: MouseEvent) => {
            const td = (e.target as HTMLElement)?.closest?.('td') as HTMLElement | null;
            if (!td || td.parentElement?.tagName !== 'TR') return;
            // Reason 单元格里现在有 Source/状态徽标，优先用 title（纯 reason）做 tooltip
            const text = td.title || td.textContent || '';
            if (!text || text === '-') return;
            // scrollWidth>clientWidth 表示内容被 overflow:hidden 截断（仅溢出时显示）
            if (td.scrollWidth <= td.clientWidth + 1) return;
            if (hideTimer) {
                clearTimeout(hideTimer);
                hideTimer = null;
            }
            show(text, e.clientX, e.clientY);
        });
        callsPanel.addEventListener('mouseout', (e: MouseEvent) => {
            const td = (e.target as HTMLElement)?.closest?.('td') as HTMLElement | null;
            if (!td) return;
            hideTimer = setTimeout(hide, 120);
        });
        callsPanel.addEventListener('mouseleave', hide);
    }

    async _initConf() {
        const panel = this.shadow.querySelector('#ag-conf') as HTMLElement;
        panel.innerHTML = configHTML();
        bindDropdownSelects(panel);

        // Toggle helper
        const _tog = (el: HTMLElement | null, on: boolean) => {
            if (!el) return;
            el.classList.toggle('on', on);
            el.setAttribute('aria-checked', String(on));
        };

        // Master switch
        const ms = this.shadow.querySelector('#ag-master') as HTMLElement;
        if (ms) {
            try {
                const en = await (window as any).applicationAPI?.callMainWorld('getEnabled');
                _tog(ms, en !== false);
            } catch {}
            ms.addEventListener('click', () => {
                const on = !ms.classList.contains('on');
                _tog(ms, on);
                try {
                    (window as any).applicationAPI?.callMainWorld('setEnabled', on);
                } catch {}
                // 服务启动/停止由 main 进程处理，切回 Dashboard 标签页时自动刷新
            });
        }

        await this._loadModels();

        // 刷新服务状态区（显示真实运行状态与错误信息）
        this._refreshServiceStatus();

        // LLM toggle（初始化从后端读真实状态，避免硬编码默认）
        const llm = this.shadow.querySelector('#ag-llm-toggle') as HTMLElement;
        // 记录 LLM 开关最新状态，用于 LLM 关闭时禁用模型/超时/确认按钮
        let llmOn = true;
        /** 根据 LLM 开关状态，禁用/启用模型、超时、确认修改按钮（LLM 关闭时这些设置无意义） */
        const _setLLMConfigEnabled = (enabled: boolean) => {
            const select = this.shadow.querySelector('#ag-llm-model') as HTMLButtonElement;
            const input = this.shadow.querySelector('#ag-llm-timeout') as HTMLInputElement;
            const btn = this.shadow.querySelector('#ag-llm-apply') as HTMLButtonElement;
            if (select) updateDropdownSelect(select, select.value, undefined, !enabled);
            if (input) input.disabled = !enabled;
            if (btn) btn.disabled = !enabled;
        };
        if (llm) {
            try {
                const llmInit = await (window as any).applicationAPI?.callMainWorld('getEnableLLM');
                llmOn = llmInit !== false;
                _tog(llm, llmOn);
                _setLLMConfigEnabled(llmOn);
            } catch {}
            llm.addEventListener('click', async () => {
                const on = !llm.classList.contains('on');
                // 启用/关闭 LLM 深度分析都会重启 AgentMoss 服务，弹窗提醒用户可能短暂中断
                const confirmed = await showConfirmModal({
                    icon: 'fa-microchip',
                    title: on ? tr('llmEnableConfirmTitle') : tr('llmDisableConfirmTitle'),
                    message: on ? tr('llmEnableConfirmMsg') : tr('llmDisableConfirmMsg'),
                    confirmText: on ? tr('llmEnableConfirmBtn') : tr('llmDisableConfirmBtn'),
                    cancelText: tr('cancel'),
                    variant: on ? 'info' : 'danger'
                });
                if (!confirmed) return; // 取消则保持原状态
                _tog(llm, on);
                llmOn = on;
                _setLLMConfigEnabled(on); // LLM 关闭时禁用模型/超时/确认按钮
                try {
                    (window as any).applicationAPI?.callMainWorld('setEnableLLM', on);
                } catch {}
            });
        }

        // 多 session 分析 toggle（初始化从后端读真实状态；改动会重启 agent-gate/agent-moss，弹窗提醒）
        const msess = this.shadow.querySelector('#ag-multisession-toggle') as HTMLElement;
        if (msess) {
            try {
                const msOn = await (window as any).applicationAPI?.callMainWorld('getMultiSessionAnalysis');
                _tog(msess, msOn !== false);
            } catch {}
            msess.addEventListener('click', async () => {
                const on = !msess.classList.contains('on');
                const confirmed = await showConfirmModal({
                    icon: 'fa-diagram-project',
                    title: on ? tr('multiSessionEnable') : tr('multiSessionTitle'),
                    message: tr('multiSessionDesc'),
                    confirmText: on ? tr('multiSessionEnableConfirmBtn') : tr('multiSessionDisableConfirmBtn'),
                    cancelText: tr('cancel'),
                    variant: on ? 'info' : 'danger'
                });
                if (!confirmed) return; // 取消则保持原状态（此前未检查返回值，两个按钮都叫"取消"且点哪个都会切换）
                _tog(msess, on);
                try {
                    (window as any).applicationAPI?.callMainWorld('setMultiSessionAnalysis', on);
                } catch {}
            });
        }

        // 历史保留策略：归档开关 + 开始归档条数 + 删除老归档 MB（只暴露这三项）
        const hrToggle = this.shadow.querySelector('#ag-history-archive-toggle') as HTMLElement;
        const hrConfig = this.shadow.querySelector('#ag-history-config') as HTMLElement;
        const hrRecords = this.shadow.querySelector('#ag-history-max-records') as HTMLInputElement;
        const hrArchive = this.shadow.querySelector('#ag-archive-max-mb') as HTMLInputElement;
        const hrSave = this.shadow.querySelector('#ag-history-save') as HTMLButtonElement;
        let hrEnabled = true;
        const _applyHistoryEnabledUi = () => {
            _tog(hrToggle, hrEnabled);
            if (hrConfig) hrConfig.style.opacity = hrEnabled ? '1' : '0.5';
            if (hrRecords) hrRecords.disabled = !hrEnabled;
            if (hrArchive) hrArchive.disabled = !hrEnabled;
        };
        const _loadHistoryRetention = async () => {
            try {
                const cfg = await (window as any).applicationAPI?.callMainWorld('getHistoryRetention');
                hrEnabled = cfg?.enabled !== false;
                if (hrRecords) hrRecords.value = String(cfg?.maxRecords ?? 100000);
                if (hrArchive) hrArchive.value = String(cfg?.archiveMaxMb ?? 512);
                // 存储位置（记录文件 + 归档目录）
                const dbPathEl = this.shadow.querySelector('#ag-history-dbpath') as HTMLElement;
                const archiveDirEl = this.shadow.querySelector('#ag-history-archivedir') as HTMLElement;
                if (dbPathEl) dbPathEl.textContent = cfg?.dbPath || '-';
                if (archiveDirEl) archiveDirEl.textContent = cfg?.archiveDir || '-';
                _applyHistoryEnabledUi();
            } catch {}
        };
        // 当前进度：已有记录数 / 主库存量 / 归档文件数与大小
        const hrStats = this.shadow.querySelector('#ag-history-stats') as HTMLElement;
        const _loadHistoryStats = async () => {
            if (!hrStats) return;
            try {
                const s = await (window as any).applicationAPI?.callMainWorld('getStorageOversize');
                if (!s) {
                    hrStats.textContent = tr('historyStatsUnavailable');
                    return;
                }
                const fmt = (n: number) => Number(n || 0).toLocaleString(isZh() ? 'zh-CN' : 'en-US');
                hrStats.textContent =
                    `${tr('historyStatsLabel')}: ${fmt(s.toolCalls)} ${tr('historyStatsRecords')} · ` +
                    `${tr('historyStatsMain')} ${s.totalMB ?? 0} MB · ` +
                    `${tr('historyStatsArchive')} ${fmt(s.archiveFiles)} ${tr('historyStatsFiles')} / ${s.archiveMB ?? 0} MB`;
            } catch {
                hrStats.textContent = tr('historyStatsUnavailable');
            }
        };
        await _loadHistoryRetention();
        await _loadHistoryStats();
        if (hrToggle) {
            hrToggle.addEventListener('click', () => {
                hrEnabled = !hrEnabled;
                _applyHistoryEnabledUi();
            });
        }
        if (hrSave) {
            hrSave.addEventListener('click', async () => {
                const maxRecords = Math.max(1000, Math.min(1000000, Number(hrRecords?.value) || 100000));
                const archiveMaxMb = Math.max(64, Math.min(4096, Number(hrArchive?.value) || 512));
                const ok = await showConfirmModal({
                    icon: 'fa-database',
                    title: tr('historyRetentionTitle'),
                    message: tr('historySaveConfirm'),
                    confirmText: tr('historySaveBtn'),
                    cancelText: tr('cancel'),
                    variant: 'info'
                });
                if (!ok) return;
                try {
                    (window as any).applicationAPI?.callMainWorld('setHistoryRetention', {
                        enabled: hrEnabled,
                        maxRecords,
                        archiveMaxMb
                    });
                    // 服务重启约 1.5s 后恢复，延迟刷新当前进度
                    setTimeout(() => {
                        void _loadHistoryStats();
                    }, 2500);
                } catch {}
            });
        }

        // 恶意技能检测 toggle（初始化从后端读真实状态，避免硬编码默认）
        const ms2 = this.shadow.querySelector('#ag-malskill-toggle') as HTMLElement;
        if (ms2) {
            try {
                const msOn = await (window as any).applicationAPI?.callMainWorld('getMaliciousSkillDetection');
                _tog(ms2, msOn !== false);
            } catch {}
            ms2.addEventListener('click', () => {
                const on = !ms2.classList.contains('on');
                _tog(ms2, on);
                try {
                    (window as any).applicationAPI?.callMainWorld('setMaliciousSkillDetection', on);
                } catch {}
            });
        }

        // LLM model 下拉（选中已在 _loadModels 完成）。修改不立即保存，点「确认修改并重启」才生效。
        const lm = this.shadow.querySelector('#ag-llm-model') as HTMLButtonElement;
        const to = this.shadow.querySelector('#ag-llm-timeout') as HTMLInputElement;
        const applyBtn = this.shadow.querySelector('#ag-llm-apply') as HTMLButtonElement;
        // LLM timeout 初始化从后端读真实值
        if (to) {
            try {
                const tv = await (window as any).applicationAPI?.callMainWorld('getLLMTimeout');
                if (tv && tv >= 10 && tv <= 600) to.value = String(tv);
            } catch {}
        }
        // 「确认修改并重启」：先确认，再一次性保存模型 + 超时（触发重启生效）
        if (applyBtn) {
            applyBtn.addEventListener('click', async () => {
                if (!llmOn) return; // LLM 关闭时不应保存
                // 弹窗告知用户即将重启
                const confirmed = await showConfirmModal({
                    icon: 'fa-microchip',
                    title: tr('llmApplyBtn'),
                    message: tr('llmApplyConfirmMsg'),
                    confirmText: tr('confirm'),
                    cancelText: tr('cancel'),
                    variant: 'info'
                });
                if (!confirmed) return;
                // 合并保存模型 + 超时，触发一次重启
                const modelVal = lm ? lm.value || '' : '';
                const timeoutVal = to ? parseInt(to.value, 10) : NaN;
                try {
                    await (window as any).applicationAPI?.callMainWorld(
                        'setLLMConfig',
                        modelVal,
                        timeoutVal >= 10 && timeoutVal <= 600 ? timeoutVal : undefined
                    );
                } catch {}
            });
        }

        // Security level
        const sl = this.shadow.querySelector('#ag-sec-level') as HTMLButtonElement;
        const sd = this.shadow.querySelector('#ag-sec-desc') as HTMLElement;
        const dm: Record<string, string> = {
            low: tr('securityDescLow'),
            medium: tr('securityDescMedium'),
            high: tr('securityDescHigh')
        };
        const upd = (v: string) => {
            if (sd) sd.textContent = dm[v] || '';
        };

        try {
            const lv = await (window as any).applicationAPI?.callMainWorld('getSecurityLevel');
            if (lv && ['low', 'medium', 'high'].includes(lv)) {
                updateDropdownSelect(sl, lv);
                upd(lv);
            } else {
                upd('medium');
            }
        } catch {}
        if (sl) {
            sl.addEventListener('change', () => {
                upd(sl.value);
                try {
                    (window as any).applicationAPI?.callMainWorld('setSecurityLevel', sl.value);
                } catch {}
            });
        }

        // Floating window toggle
        const ft = this.shadow.querySelector('#ag-floating-toggle') as HTMLElement;
        if (ft) {
            try {
                const fwConfig = await (window as any).applicationAPI?.callMainWorld('getFloatingWindowConfig');
                const fwEnabled = fwConfig?.enabled || false;
                _tog(ft, fwEnabled);
            } catch {}
            ft.addEventListener('click', () => {
                const on = !ft.classList.contains('on');
                _tog(ft, on);
                try {
                    (window as any).applicationAPI?.callMainWorld('setFloatingWindowEnabled', on);
                } catch {}
            });
            // 监听 setting 变化，同步浮窗 toggle / opacity / 总开关状态。
            // application frame 自身未暴露 settingAPI，回退到顶层窗口的 settingAPI
            // （与 filemgr 一致：主窗口 contextBridge 暴露的 onSettingChanged 可跨 frame 访问）。
            try {
                const settingAPI = (window as any).settingAPI ?? (window as any).top?.settingAPI;
                const unsub = settingAPI?.onSettingChanged?.((data: any) => {
                    const agCfg = data?.applications?.agentgate || {};
                    // 同步浮窗显示开关
                    _tog(ft, agCfg.floatingWindowEnabled === true);
                    // 同步透明度 slider
                    if (fo && fov && agCfg.floatingWindowOpacity !== undefined) {
                        fo.value = String(agCfg.floatingWindowOpacity);
                        fov.textContent = Number(agCfg.floatingWindowOpacity).toFixed(2);
                    }
                    // 同步总开关状态（直接从广播数据读取，避免 IPC 往返时序问题）
                    if (ms) _tog(ms, agCfg.enabled === true);
                    // 同步恶意技能检测开关
                    if (ms2) _tog(ms2, agCfg.maliciousSkillDetection === true);
                    // 同步多 session 分析开关
                    if (msess) _tog(msess, agCfg.multiSessionAnalysis === true);
                    // 同步历史保留策略
                    void _loadHistoryRetention();
                });
                // 存储 unsub 以便 disconnectedCallback 时清理
                this._settingUnsub = unsub;
            } catch {}
        }

        // Floating window opacity
        const fo = this.shadow.querySelector('#ag-floating-opacity') as HTMLInputElement;
        const fov = this.shadow.querySelector('#ag-floating-opacity-val') as HTMLElement;
        if (fo && fov) {
            try {
                const fwConfig = await (window as any).applicationAPI?.callMainWorld('getFloatingWindowConfig');
                const fwOpacity = fwConfig?.opacity ?? 0.76;
                fo.value = String(fwOpacity);
                fov.textContent = fwOpacity.toFixed(2);
            } catch {}
            fo.addEventListener('input', () => {
                const val = parseFloat(fo.value);
                fov.textContent = val.toFixed(2);
                try {
                    (window as any).applicationAPI?.callMainWorld('setFloatingWindowOpacity', val);
                } catch {}
            });
        }

        // Reset floating window button
        const resetBtn = this.shadow.querySelector('#ag-floating-reset') as HTMLElement;
        if (resetBtn) {
            resetBtn.addEventListener('click', () => {
                try {
                    // 重置透明度到默认值 0.76（通过 setting:changed 自动同步到浮窗）
                    (window as any).applicationAPI?.callMainWorld('setFloatingWindowOpacity', 0.76);
                } catch {}
                try {
                    if (fo) fo.value = '0.76';
                    if (fov) fov.textContent = '0.76';
                } catch {}
                // 重置位置（通过 parent.postMessage 通知主 window）
                try {
                    window.parent.postMessage({ type: 'RESET_FLOATING_WINDOW_POSITION' }, '*');
                } catch {}
            });
        }

        // Storage type & paths
        const sqliteRadio = this.shadow.querySelector('#ag-storage-sqlite') as HTMLInputElement;
        const jsonRadio = this.shadow.querySelector('#ag-storage-json') as HTMLInputElement;
        const sqliteActive = this.shadow.querySelector('#ag-storage-sqlite-active') as HTMLElement;
        const jsonActive = this.shadow.querySelector('#ag-storage-json-active') as HTMLElement;
        const sqliteSection = this.shadow.querySelector('#ag-sqlite-path-section') as HTMLElement;
        const jsonSection = this.shadow.querySelector('#ag-json-path-section') as HTMLElement;
        const switchMsg = this.shadow.querySelector('#ag-storage-switch-msg') as HTMLElement;
        const sqliteUnavailMsg = this.shadow.querySelector('#ag-sqlite-unavailable-msg') as HTMLElement;

        // 用户选择的存储类型（radio checked 状态）
        let selectedType = 'sqlite';
        // 实际生效的存储类型（active 标记）
        let effectiveType = 'sqlite';

        try {
            selectedType =
                (await (window as any).applicationAPI?.callMainWorld('getStorageTypeConfigured')) || 'sqlite';
        } catch {}
        try {
            effectiveType = (await (window as any).applicationAPI?.callMainWorld('getStorageType')) || 'json';
        } catch {}

        // 检查 SQLite 是否可用
        let sqliteAvailable = true;
        try {
            const check = await (window as any).applicationAPI?.callMainWorld('checkSqliteAvailable');
            if (check && !check.available) {
                sqliteAvailable = false;
                sqliteUnavailMsg.style.display = '';
                // 禁用 sqlite radio
                if (sqliteRadio) sqliteRadio.disabled = true;
            }
        } catch {}

        const updateStorageUI = (type: string) => {
            // radio 显示用户选择的类型
            if (sqliteRadio) sqliteRadio.checked = type === 'sqlite';
            if (jsonRadio) jsonRadio.checked = type === 'json';
            // active 标记显示实际生效的类型
            if (sqliteActive) sqliteActive.style.display = effectiveType === 'sqlite' ? '' : 'none';
            if (jsonActive) jsonActive.style.display = effectiveType === 'json' ? '' : 'none';
            // 根据选择显示对应路径区域
            if (sqliteSection) sqliteSection.style.display = type === 'sqlite' ? '' : 'none';
            if (jsonSection) jsonSection.style.display = type === 'json' ? '' : 'none';
            // 如果选择的类型和实际生效不同，显示切换警告
            if (switchMsg) switchMsg.style.display = type !== effectiveType ? '' : 'none';
        };

        updateStorageUI(selectedType);

        // Radio 切换事件
        if (sqliteRadio) sqliteRadio.addEventListener('change', () => updateStorageUI('sqlite'));
        if (jsonRadio) jsonRadio.addEventListener('change', () => updateStorageUI('json'));

        // 切换存储类型确认按钮
        const switchOk = this.shadow.querySelector('#ag-storage-switch-ok') as HTMLElement;
        if (switchOk)
            switchOk.addEventListener('click', async () => {
                const newType = sqliteRadio?.checked ? 'sqlite' : 'json';
                try {
                    await (window as any).applicationAPI?.callMainWorld('setStorageType', newType);
                } catch {}
                selectedType = newType;
                effectiveType = newType;
                updateStorageUI(newType);
            });

        // SQLite path (db)
        const db = this.shadow.querySelector('#ag-db') as HTMLInputElement;
        const de = this.shadow.querySelector('#ag-db-edit') as HTMLElement;
        const dok = this.shadow.querySelector('#ag-db-ok') as HTMLElement;
        const dc = this.shadow.querySelector('#ag-db-cancel') as HTMLElement;
        const dm2 = this.shadow.querySelector('#ag-db-msg') as HTMLElement;

        try {
            const p = await (window as any).applicationAPI?.callMainWorld('getDbPath');
            if (db) db.value = p || '';
        } catch {}

        const enterDb = () => {
            if (db) db.removeAttribute('readonly');
            de.style.display = 'none';
            dok.style.display = '';
            dc.style.display = '';
            dm2.style.display = '';
        };
        const exitDb = async () => {
            try {
                const p = await (window as any).applicationAPI?.callMainWorld('getDbPath');
                if (db) db.value = p || '';
            } catch {}
            if (db) db.setAttribute('readonly', 'true');
            de.style.display = '';
            dok.style.display = 'none';
            dc.style.display = 'none';
            dm2.style.display = 'none';
        };

        if (de) de.addEventListener('click', enterDb);
        if (dc) dc.addEventListener('click', exitDb);
        if (dok)
            dok.addEventListener('click', async () => {
                const np = db?.value?.trim();
                if (np)
                    try {
                        await (window as any).applicationAPI?.callMainWorld('setDbPath', np);
                    } catch {}
                // 同时切换存储类型为 sqlite（如果当前不是 sqlite）
                const newType = sqliteRadio?.checked ? 'sqlite' : 'json';
                if (newType !== effectiveType) {
                    try {
                        await (window as any).applicationAPI?.callMainWorld('setStorageType', newType);
                    } catch {}
                    selectedType = newType;
                    effectiveType = newType;
                    updateStorageUI(newType);
                }
                exitDb();
            });

        // JSON path
        const jsonDir = this.shadow.querySelector('#ag-json-dir') as HTMLInputElement;
        const je = this.shadow.querySelector('#ag-json-edit') as HTMLElement;
        const jok = this.shadow.querySelector('#ag-json-ok') as HTMLElement;
        const jc = this.shadow.querySelector('#ag-json-cancel') as HTMLElement;
        const jm = this.shadow.querySelector('#ag-json-msg') as HTMLElement;

        try {
            const p = await (window as any).applicationAPI?.callMainWorld('getJsonDataDir');
            if (jsonDir) jsonDir.value = p || '';
        } catch {}

        const enterJson = () => {
            if (jsonDir) jsonDir.removeAttribute('readonly');
            je.style.display = 'none';
            jok.style.display = '';
            jc.style.display = '';
            jm.style.display = '';
        };
        const exitJson = async () => {
            try {
                const p = await (window as any).applicationAPI?.callMainWorld('getJsonDataDir');
                if (jsonDir) jsonDir.value = p || '';
            } catch {}
            if (jsonDir) jsonDir.setAttribute('readonly', 'true');
            je.style.display = '';
            jok.style.display = 'none';
            jc.style.display = 'none';
            jm.style.display = 'none';
        };

        if (je) je.addEventListener('click', enterJson);
        if (jc) jc.addEventListener('click', exitJson);
        if (jok)
            jok.addEventListener('click', async () => {
                const np = jsonDir?.value?.trim();
                if (np)
                    try {
                        await (window as any).applicationAPI?.callMainWorld('setJsonDataDir', np);
                    } catch {}
                // 同时切换存储类型为 json（如果当前不是 json）
                const newType = jsonRadio?.checked ? 'json' : 'sqlite';
                if (newType !== effectiveType) {
                    try {
                        await (window as any).applicationAPI?.callMainWorld('setStorageType', newType);
                    } catch {}
                    selectedType = newType;
                    effectiveType = newType;
                    updateStorageUI(newType);
                }
                exitJson();
            });
    }

    /** 查询主进程 Bridge 状态并更新配置页的服务状态指示器 */
    async _refreshServiceStatus() {
        const mossDot = this.shadow.querySelector('.ag-status-row .ag-status-dot') as HTMLElement | null;
        const mossSt = this.shadow.querySelector('#ag-moss-st') as HTMLElement | null;
        const mossAddr = this.shadow.querySelector('#ag-moss-addr') as HTMLElement | null;
        const gateDot = this.shadow.querySelectorAll('.ag-status-row .ag-status-dot')[1] as HTMLElement | null;
        const gateSt = this.shadow.querySelector('#ag-gate-st') as HTMLElement | null;
        const gateAddr = this.shadow.querySelector('#ag-gate-addr') as HTMLElement | null;
        const errBox = this.shadow.querySelector('#ag-bridge-error') as HTMLElement | null;

        let mossRunning = false;
        let gateRunning = false;
        let mossPort = 0;
        let gatePort = 0;
        let lastError: string | null = null;
        try {
            const status = await (window as any).applicationAPI?.callMainWorld('getBridgeStatus');
            if (status) {
                mossRunning = !!status.mossRunning;
                gateRunning = !!status.gateRunning;
                mossPort = status.mossPort || 0;
                gatePort = status.gatePort || 0;
                lastError = status.lastError || null;
            }
        } catch {
            /* callMainWorld unavailable */
        }

        const apply = (
            dot: HTMLElement | null,
            stEl: HTMLElement | null,
            addrEl: HTMLElement | null,
            running: boolean,
            port: number
        ) => {
            if (dot) {
                dot.classList.toggle('ag-status-dot-running', running);
                dot.classList.toggle('ag-status-dot-stopped', !running);
            }
            if (stEl) stEl.textContent = running ? tr('statusRunning') : tr('statusStopped');
            if (addrEl) addrEl.textContent = port ? `127.0.0.1:${port}` : '';
        };
        apply(mossDot, mossSt, mossAddr, mossRunning, mossPort);
        apply(gateDot, gateSt, gateAddr, gateRunning, gatePort);

        if (errBox) {
            if (lastError) {
                errBox.style.display = '';
                errBox.textContent = lastError;
            } else {
                errBox.style.display = 'none';
                errBox.textContent = '';
            }
        }
    }

    async _loadModels() {
        const sel = this.shadow.querySelector('#ag-llm-model') as HTMLButtonElement;
        if (!sel) return;
        try {
            const api = (window as any).applicationAPI;
            const models: { alias: string; name: string }[] = (await api?.callMainWorld('getModels')) ?? [];
            const options = [
                { value: '', label: tr('llmModelDefault') },
                ...models.map((model) => ({ value: model.alias, label: `${model.alias} (${model.name})` }))
            ];
            let chosen = '';
            try {
                chosen = (await api?.callMainWorld('getLLMModel')) || '';
            } catch {}
            if (sel.isConnected) updateDropdownSelect(sel, chosen, options);
        } catch {}
    }

    disconnectedCallback() {
        // 清理 setting 监听器，避免内存泄漏
        if (this._settingUnsub) {
            this._settingUnsub();
            this._settingUnsub = null;
        }
    }
}

customElements.define('agentgate-entry-widget', AgentGateEntryWidget);
