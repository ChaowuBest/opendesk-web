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

import { BaseApplication, EventDecl } from '../base';
import { localizeServerState, t } from './locale/index.js';
import { BaseToolset } from '../../aikernel/tool';
import { z } from 'zod';
import { Setting } from '../../utils/setting.js';
import type { ModelInstance } from '../../utils/setting.js';
import { lookupKnownContextSize } from '../../utils/model-context.js';
import { ModelContextBudgets } from '../../aikernel/compaction/model-context-budget.js';
import {
    DeleteMcpServerTool,
    GetMcpRegistryEntryTool,
    ImportMcpServersFromJsonTool,
    InstallMcpServerFromRegistryTool,
    InstallMcpServerTool,
    ListMcpRegistriesTool,
    ListMcpServersTool,
    ReconnectMcpServerTool,
    SearchMcpRegistryTool,
    ToggleMcpServerTool,
    UpdateMcpServerTool
} from './tools.js';
import { createMcpToolset } from './mcp-lazy-tools.js';
import { scaleEagerDefinitionBudget } from './mcp-catalog.js';
import type { TaskState } from '../../aikernel/states/tasks.js';
import { Skill } from '../../aikernel/skill.js';
import type {
    McpBatchFailure,
    McpBatchOperationResult,
    McpServerConfig,
    McpServerState,
    McpToolInfo
} from './common.js';
import McpMgrWorker from './worker';
import { MANAGE_MCP_SKILL } from './skills.js';
import { parseJsonWithRepair } from '../../../utils/json.js';
// platformT：读取主 locale 中跨应用共享的平台词条（harmony.localRuntime.*）
import { t as platformT } from '../../../locale/index.js';
import {
    ensureMcpRegistriesSynced,
    getRegistriesInfo,
    getRegistry,
    parseInstallUrl,
    searchRegistry,
    type SearchResult
} from './registry/index.js';
import { createHash } from 'crypto';
import { logger } from '../../utils/logger.js';
import { toErrorMessage } from '../../../common/utils/error.js';
import { getProvidedMcpServers, onMcpServerProvidersChanged } from './provider.js';
import {
    getHarmonyLocalRuntimeFeatureAvailability,
    getHarmonyStdioCommandAvailability,
    type HarmonyLocalRuntimeFeatureAvailability
} from '../../../platforms/bridges/harmonyos/local-runtime.js';

function getLocalRuntimeUnavailableMessage(availability: HarmonyLocalRuntimeFeatureAvailability): string {
    return availability.reason === 'tablet-local-runtime-disabled'
        ? platformT('harmony.localRuntime.tabletUnavailable')
        : platformT('harmony.localRuntime.pcMissing', { capabilities: availability.missing.join(', ') });
}

const McpServerConfigSchema = z.object({
    id: z.string().describe('服务唯一标识符（自动生成）').default(''),
    name: z.string().describe('MCP 显示名称，如 filesystem、github 等').default(''),
    displayName: z
        .string()
        .describe('面向用户的展示名，如 Registry 条目名「天眼查MCP」；未设置时 UI 回退到 name')
        .optional(),
    transport: z
        .enum(['stdio', 'sse', 'streamableHttp'])
        .describe('传输协议类型：stdio 本地命令行进程，sse 服务器推送事件，streamableHttp 流式 HTTP')
        .default('stdio'),
    enabled: z.boolean().describe('是否启用该 MCP').default(true),
    command: z.string().describe('stdio 传输时执行的命令，如 npx、node、python 等').optional(),
    args: z.array(z.string()).describe('stdio 传输时的命令行参数列表').default([]),
    cwd: z.string().describe('stdio 传输时的工作目录路径').optional(),
    url: z.string().describe('sse/streamableHttp 传输时的服务端 URL 地址').optional(),
    env: z.record(z.string(), z.string()).describe('stdio 传输时附加的环境变量键值对').default({}),
    headers: z.record(z.string(), z.string()).describe('sse/streamableHttp 传输时附加的 HTTP 请求头').default({}),
    source: z.string().optional().describe('MCP 配置来源'),
    registryId: z.string().optional().describe('来源 MCP Registry ID'),
    registryMcpId: z.string().optional().describe('来源 MCP Registry 条目 ID')
});

const McpMgrConfigSchema = z.object({
    servers: z.array(McpServerConfigSchema).describe('MCP 配置列表').default([])
});

const AgentMcpServerConfigSchema = z
    .object({
        id: z.string().optional(),
        name: z.string().trim().min(1),
        transport: z.enum(['stdio', 'sse', 'streamableHttp']).default('stdio'),
        enabled: z.boolean().default(true),
        command: z.string().optional(),
        args: z.array(z.string()).default([]),
        cwd: z.string().optional(),
        url: z.string().optional(),
        env: z.record(z.string(), z.string()).default({}),
        headers: z.record(z.string(), z.string()).default({})
    })
    .superRefine((server, context) => {
        if (server.transport === 'stdio' && !server.command) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                message: 'command is required for stdio transport',
                path: ['command']
            });
        }
        if ((server.transport === 'sse' || server.transport === 'streamableHttp') && !server.url) {
            context.addIssue({
                code: z.ZodIssueCode.custom,
                message: `url is required for ${server.transport} transport`,
                path: ['url']
            });
        }
    });

const AgentMcpConfigSchema = z.object({
    servers: z.array(AgentMcpServerConfigSchema).default([])
});

export interface AgentMcpRegistration {
    agentId: string;
    config: unknown;
}

/**
 * 仅使用本地证据解析模型上下文窗口：用户配置 → 运行期学习窗口 → 内置模型表。
 * getToolsets 每轮对话都会同步构建，这里绝不能触发网络查询（fetchContextSizeFromAPI）。
 */
export function resolveLocalContextWindow(model?: string): number {
    try {
        const setting = Setting.getInstance();
        let instance: ModelInstance | null;
        if (typeof model === 'string') {
            instance = setting.getModelInstance(model, 'chat');
            if (!instance) return lookupKnownContextSize(model);
        } else {
            instance = setting.getDefaultModelInstance();
            if (!instance) return 0;
        }
        if (instance.context_length && instance.context_length > 0) {
            return instance.context_length;
        }
        const learnedWindow = ModelContextBudgets.getLearnedWindow(instance);
        if (learnedWindow !== undefined) return learnedWindow;
        const knownSize = lookupKnownContextSize(instance.model_name);
        if (knownSize > 0) return knownSize;
        if (typeof model === 'string') {
            const fallbackKnownSize = lookupKnownContextSize(model);
            if (fallbackKnownSize > 0) return fallbackKnownSize;
        }
        return 0;
    } catch {
        return 0;
    }
}

export class McpMgrApplication extends BaseApplication {
    private readonly disposeProviderListener: () => void;

    constructor() {
        super('mcpmgr');
        this.disposeProviderListener = onMcpServerProvidersChanged(() => {
            this.sendEventToSubscribers('serversUpdated');
        });
    }

    getName(): string {
        return t('app.name');
    }

    static getWorkerClass() {
        return McpMgrWorker;
    }

    static getConfigSchema(): z.ZodObject<any> {
        return McpMgrConfigSchema;
    }

    public getServersFromConfig(): McpServerConfig[] {
        const config = this.getConfig() as z.output<typeof McpMgrConfigSchema>;
        return JSON.parse(JSON.stringify(config?.servers || []));
    }

    async getServersForUI(): Promise<McpServerState[]> {
        let configured: McpServerState[] = [];
        try {
            const result = await this.callWorker('getServers');
            if (result.status === 'ok') configured = result.data as McpServerState[];
        } catch {
            configured = [];
        }
        // 插件技能注入的内部 server 由插件拥有：设置界面只读展示（状态/工具/来源），
        // 不提供启停与删除入口
        const configuredForUI = configured.map((state) => {
            const server = localizeServerState(state);
            return server.pluginSkillName !== undefined ? { ...server, readOnly: true } : server;
        });
        return [...configuredForUI, ...(await getProvidedMcpServers())];
    }

    private saveServersToConfig(servers: McpServerConfig[]): void {
        const setting = Setting.getInstance();
        const fullData = JSON.parse(JSON.stringify(setting.data));
        if (!fullData.applications) fullData.applications = {};
        fullData.applications[this.bundleName] = {
            ...fullData.applications[this.bundleName],
            servers
        };
        setting.setData(fullData);
    }

    /**
     * 原子替换所有由 AgentOffice 提供的 agent 专属 MCP server。
     * 这些配置只存在于运行时，不写入 MCPMgr 的通用用户配置。
     */
    async replaceAgentServers(registrations: AgentMcpRegistration[]): Promise<void> {
        const servers: McpServerConfig[] = [];

        for (const registration of registrations) {
            try {
                const parsed = AgentMcpConfigSchema.parse(registration.config);
                const seenNames = new Set<string>();
                for (const server of parsed.servers) {
                    if (!server.enabled) continue;
                    if (seenNames.has(server.name)) {
                        logger.warn(
                            `MCPMgr: duplicate MCP server name "${server.name}" for agent ${registration.agentId}, skipping`
                        );
                        continue;
                    }
                    seenNames.add(server.name);
                    const sourceId = server.id?.trim() || server.name;
                    const id = `agent_${createHash('sha256')
                        .update(`${registration.agentId}\0${sourceId}`)
                        .digest('hex')
                        .slice(0, 24)}`;
                    servers.push({
                        ...server,
                        id,
                        source: 'Agent',
                        agentIds: [registration.agentId]
                    });
                }
            } catch (error) {
                logger.warn(`MCPMgr: invalid MCP config for agent ${registration.agentId}, skipping: ${error}`);
            }
        }

        const result = await this.callWorker('replaceAgentServers', servers);
        if (result.status !== 'ok') {
            throw new Error(result.message || 'Failed to register custom agent MCP servers');
        }
    }

    /**
     * 原子替换插件技能注入的内部 MCP server。
     *
     * 语义与 replaceAgentServers 一致：只存在于运行时，不写入 MCPMgr 的通用用户配置；
     * 由 pluginmgr 在插件 bootstrap 与差量启停/安装/卸载后全量同步，随插件移除而移除。
     * 这类 server 的工具不进入全局工具视角（getToolsets），只作为所属技能的
     * 内部工具集渐进式披露；设置界面可见、连接生命周期由本 worker 统一维护。
     */
    async replacePluginSkillServers(servers: McpServerConfig[]): Promise<void> {
        const result = await this.callWorker('replacePluginSkillServers', servers);
        if (result.status !== 'ok') {
            throw new Error(result.message || 'Failed to replace plugin skill MCP servers');
        }
    }

    /**
     * 幂等补齐插件技能内部 MCP server（不删除其它技能的 server）并确保其已连接。
     * 由 pluginmgr 在技能加载前调用，同时承担 worker 重启等场景下自愈；
     * 内容未变化且连接健康时 worker 静默返回，不触发重连。
     */
    async ensurePluginSkillServers(servers: McpServerConfig[]): Promise<void> {
        const result = await this.callWorker('ensurePluginSkillServers', servers);
        if (result.status !== 'ok') {
            throw new Error(result.message || 'Failed to ensure plugin skill MCP servers');
        }
    }

    /**
     * 技能详情展示前的懒加载触发点：确保指定技能的内部 MCP server 已连接，
     * 返回这些 server 的最新状态（含已发现工具）。
     */
    async revealPluginSkillServers(pluginId: string, skillName: string): Promise<McpServerState[]> {
        const connectResult = await this.callWorker('connectPluginSkillServers', pluginId, skillName);
        if (connectResult.status !== 'ok') {
            throw new Error(connectResult.message || 'Failed to connect plugin skill MCP servers');
        }
        return (await this.getPluginSkillServers()).filter(
            (state) => state.pluginId === pluginId && state.pluginSkillName === skillName
        );
    }

    /** 查询插件技能内部 MCP server 的运行状态与已发现工具（供技能工具集组装与技能中心展示） */
    async getPluginSkillServers(): Promise<McpServerState[]> {
        const result = await this.callWorker('getServers');
        if (result.status !== 'ok') return [];
        const states = (result.data as McpServerState[]) ?? [];
        return states.filter((state) => state.pluginSkillName !== undefined).map(localizeServerState);
    }

    /** 通过 MCPMgr worker 执行插件技能内部 MCP 工具（CallSkillTool 内层工具的执行通路） */
    async callPluginSkillMcpTool(serverId: string, toolName: string, args: Record<string, unknown>): Promise<string> {
        const result = await this.callWorker('callMcpTool', serverId, toolName, args);
        if (result.status !== 'ok') throw new Error(result.message || t('error.toolCallFailed'));
        return result.data as string;
    }

    public isServerDuplicate(a: McpServerConfig, b: McpServerConfig): boolean {
        // 名称相同直接认为是重复
        if (a.name === b.name) return true;

        // stdio 传输：检查 command + args 是否相同
        if (a.transport === 'stdio' && b.transport === 'stdio') {
            if (a.command === b.command && JSON.stringify(a.args) === JSON.stringify(b.args)) {
                return true;
            }
        }

        // sse/streamableHttp 传输：检查 url 是否相同
        if (
            (a.transport === 'sse' || a.transport === 'streamableHttp') &&
            (b.transport === 'sse' || b.transport === 'streamableHttp')
        ) {
            if (a.url === b.url) {
                return true;
            }
        }

        return false;
    }

    async addServer(config: McpServerConfig): Promise<McpServerConfig> {
        this.assertServerLocalRuntimeAvailable(config);
        const servers = this.getServersFromConfig();

        // 检查是否已存在相同配置的服务器
        const duplicate = servers.find((s) => this.isServerDuplicate(s, config));
        if (duplicate) {
            throw new Error(t('error.serverDuplicate', { name: config.name }));
        }

        config.id = `mcp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        servers.push(config);
        this.saveServersToConfig(servers);
        this.sendEventToSubscribers('serversUpdated');
        return config;
    }

    async updateServer(id: string, updates: Partial<McpServerConfig>): Promise<void> {
        const servers = this.getServersFromConfig();
        const idx = servers.findIndex((s) => s.id === id);
        if (idx === -1) throw new Error(t('error.serverNotFound'));
        const updatedServer = { ...servers[idx], ...updates, id };
        this.assertServerLocalRuntimeAvailable(updatedServer);
        servers[idx] = updatedServer;
        this.saveServersToConfig(servers);
        this.sendEventToSubscribers('serversUpdated');
    }

    async deleteServer(id: string): Promise<void> {
        const servers = this.getServersFromConfig().filter((s) => s.id !== id);
        this.saveServersToConfig(servers);
        this.sendEventToSubscribers('serversUpdated');
    }

    async toggleServer(id: string, enabled: boolean): Promise<void> {
        const servers = this.getServersFromConfig();
        const server = servers.find((s) => s.id === id);
        if (!server) throw new Error(t('error.serverNotFound'));
        if (enabled) this.assertServerLocalRuntimeAvailable(server);
        server.enabled = enabled;
        this.saveServersToConfig(servers);
        this.sendEventToSubscribers('serversUpdated');
    }

    /**
     * 批量启用/禁用：一次读写配置，单条失败（不存在 / 本机运行时不满足）只记录到 failed，
     * 不影响其余条目，也不再逐条触发 serversUpdated。
     */
    async setServersEnabled(ids: string[], enabled: boolean): Promise<McpBatchOperationResult> {
        const servers = this.getServersFromConfig();
        const byId = new Map(servers.map((server) => [server.id, server]));
        const failed: McpBatchFailure[] = [];
        let changed = 0;
        for (const id of ids) {
            const server = byId.get(id);
            if (!server) {
                failed.push({ id, error: t('error.serverNotFound') });
                continue;
            }
            if (server.enabled === enabled) continue;
            if (enabled) {
                try {
                    this.assertServerLocalRuntimeAvailable(server);
                } catch (error) {
                    failed.push({ id, error: toErrorMessage(error) });
                    continue;
                }
            }
            server.enabled = enabled;
            changed += 1;
        }
        if (changed > 0) {
            this.saveServersToConfig(servers);
            this.sendEventToSubscribers('serversUpdated');
        }
        return { changed, failed };
    }

    /** 批量删除：一次写盘完成，缺失的 id 以失败明细返回 */
    async deleteServers(ids: string[]): Promise<McpBatchOperationResult> {
        const servers = this.getServersFromConfig();
        const idSet = new Set(ids);
        const existing = new Set(servers.map((server) => server.id));
        const kept = servers.filter((server) => !idSet.has(server.id));
        const removed = servers.length - kept.length;
        if (removed > 0) {
            this.saveServersToConfig(kept);
            this.sendEventToSubscribers('serversUpdated');
        }
        const failed = ids.filter((id) => !existing.has(id)).map((id) => ({ id, error: t('error.serverNotFound') }));
        return { changed: removed, failed };
    }

    async importFromJson(jsonConfig: string): Promise<number> {
        const parsed = JSON.parse(jsonConfig);
        const mcpServers = parsed.mcpServers || parsed;
        const servers = this.getServersFromConfig();
        let imported = 0;

        for (const [name, cfg] of Object.entries(mcpServers) as [string, any][]) {
            const config: McpServerConfig = {
                id: `mcp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
                name,
                transport: 'stdio',
                enabled: true,
                command: cfg.command,
                args: cfg.args || [],
                env: cfg.env || {}
            };
            if (cfg.url) {
                config.transport = cfg.url?.includes('/sse') ? 'sse' : 'streamableHttp';
                config.url = cfg.url;
                config.headers = cfg.headers || {};
            }
            this.assertServerLocalRuntimeAvailable(config);
            servers.push(config);
            imported++;
        }

        this.saveServersToConfig(servers);
        this.sendEventToSubscribers('serversUpdated');
        return imported;
    }

    private assertServerLocalRuntimeAvailable(server: McpServerConfig): void {
        if (server.transport !== 'stdio') return;
        const availability = getHarmonyStdioCommandAvailability(server.command);
        if (!availability.available) throw new Error(getLocalRuntimeUnavailableMessage(availability));
    }

    getLocalRuntimeStatus(): { available: boolean; reason: string | null; message: string | null } {
        const availability = getHarmonyLocalRuntimeFeatureAvailability('stdio-mcp');
        return {
            available: availability.available,
            reason: availability.reason,
            message: availability.available ? null : getLocalRuntimeUnavailableMessage(availability)
        };
    }

    async getMcpRegistries() {
        return getRegistriesInfo();
    }

    async searchMcpRegistry(
        registryId: string,
        query: string = '',
        page: number = 1,
        limit: number = 30,
        cursor?: string
    ): Promise<SearchResult> {
        return searchRegistry(registryId, { query, page, limit, cursor });
    }

    async getRegistryMcpDetail(registryId: string, id: string) {
        await ensureMcpRegistriesSynced();
        const registry = getRegistry(registryId);
        if (!registry) throw new Error(t('error.unknownRegistry', { id: registryId }));
        return registry.getDetail(id);
    }

    private parseMcpServerConfiguration(raw: string): Record<string, any> {
        const trimmed = raw
            .trim()
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/i, '');
        const jsonStart = trimmed.indexOf('{');
        const jsonEnd = trimmed.lastIndexOf('}');
        const jsonText = jsonStart >= 0 && jsonEnd > jsonStart ? trimmed.slice(jsonStart, jsonEnd + 1) : trimmed;

        return parseJsonWithRepair<Record<string, any>>(jsonText);
    }

    private buildServerConfigFromMcpEntry(
        name: string,
        entry: Record<string, any>,
        source: Pick<McpServerConfig, 'source' | 'registryId' | 'registryMcpId'>
    ): McpServerConfig {
        const hasUrl = typeof entry.url === 'string' && entry.url.trim().length > 0;
        const explicitTransport = typeof entry.transport === 'string' ? entry.transport : entry.type;
        const normalizedTransport =
            typeof explicitTransport === 'string' ? explicitTransport.toLowerCase().replace(/[_-]/g, '') : '';
        const transport: McpServerConfig['transport'] =
            normalizedTransport === 'sse' || normalizedTransport === 'streamablehttp' || normalizedTransport === 'stdio'
                ? normalizedTransport === 'streamablehttp'
                    ? 'streamableHttp'
                    : normalizedTransport
                : hasUrl
                  ? entry.url.includes('/sse')
                      ? 'sse'
                      : 'streamableHttp'
                  : 'stdio';

        const config: McpServerConfig = {
            id: '',
            name: entry.name || name,
            transport,
            enabled: entry.enabled ?? !entry.disabled,
            env: entry.env || {},
            headers: entry.headers || {},
            ...source
        };

        if (transport === 'stdio') {
            config.command = entry.command;
            config.args = Array.isArray(entry.args) ? entry.args.map(String) : [];
            if (entry.cwd) config.cwd = String(entry.cwd);
            if (!config.command) throw new Error(t('error.mcpMissingCommand', { name: config.name }));
        } else {
            config.url = entry.url;
            if (!config.url) throw new Error(t('error.mcpMissingUrl', { name: config.name }));
        }

        return config;
    }

    private parseServerConfigsFromRegistryConfig(
        raw: string,
        source: Pick<McpServerConfig, 'source' | 'registryId' | 'registryMcpId'>
    ): McpServerConfig[] {
        if (!raw?.trim()) return [];
        const parsed = this.parseMcpServerConfiguration(raw);
        const servers = parsed.mcpServers || parsed.servers || parsed;
        if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
            throw new Error(t('error.mcpServersNotFound'));
        }

        return Object.entries(servers).map(([name, entry]) =>
            this.buildServerConfigFromMcpEntry(name, (entry || {}) as Record<string, any>, source)
        );
    }

    async installFromRegistry(installUrl: string, force: boolean = false) {
        await ensureMcpRegistriesSynced();
        const parsed = parseInstallUrl(installUrl);
        if (!parsed) throw new Error(t('error.unrecognizedInstallUrl', { url: installUrl }));

        const registry = getRegistry(parsed.registryId);
        if (!registry) throw new Error(t('error.unknownRegistry', { id: parsed.registryId }));

        const detail = await registry.getDetail(parsed.id);
        if (!detail) throw new Error(t('error.mcpNotFound'));
        if (!detail.configuration)
            throw new Error(t('error.noInstallableConfig', { source: detail.source, name: detail.name }));

        const configs = this.parseServerConfigsFromRegistryConfig(detail.configuration, {
            source: detail.source,
            registryId: parsed.registryId,
            registryMcpId: detail.id
        });
        if (configs.length === 0)
            throw new Error(t('error.noInstallableServer', { source: detail.source, name: detail.name }));

        // 注册表条目名（如「天眼查MCP」）常与配置里的技术名（如 tyc-mcp）不同：
        // 单 server 配置时把注册表名记为展示名，避免安装前后名字对不上。
        const registryDisplayName = (detail.displayName || detail.name || '').trim();
        if (configs.length === 1 && registryDisplayName && registryDisplayName !== configs[0].name) {
            configs[0].displayName = registryDisplayName;
        }

        const installed: McpServerConfig[] = [];
        const updated: McpServerConfig[] = [];
        const skipped: McpServerConfig[] = [];

        for (const config of configs) {
            const existing = this.getServersFromConfig().find((server) => this.isServerDuplicate(server, config));
            if (existing) {
                if (force) {
                    await this.updateServer(existing.id, config);
                    updated.push({ ...config, id: existing.id });
                } else {
                    skipped.push(existing);
                }
                continue;
            }

            installed.push(await this.addServer(config));
        }

        return {
            success: true,
            name: detail.name,
            installed,
            updated,
            skipped,
            message:
                installed.length > 0 || updated.length > 0
                    ? t('install.result.summary', {
                          installed: installed.length,
                          updated: updated.length,
                          skipped: skipped.length
                      })
                    : t('install.result.noneNew', { skipped: skipped.length })
        };
    }

    async getToolsets(task?: TaskState): Promise<BaseToolset[]> {
        // 1. 现有的 MCP 工具（来自已连接的服务器）
        const loadTools = async (): Promise<McpToolInfo[]> => {
            const result = await this.callWorker('getDiscoveredTools');
            if (result.status !== 'ok') throw new Error(result.message || t('error.toolCallFailed'));
            return (result.data as McpToolInfo[]) ?? [];
        };
        let tools: McpToolInfo[];
        try {
            tools = await loadTools();
        } catch {
            return [];
        }
        if (tools.length === 0) return [];
        // 大窗口模型按比例放宽直装预算（clamp 到 [16k, 128k]）；窗口未知时回落 16k 基线走懒加载。
        const eagerBudget = scaleEagerDefinitionBudget(resolveLocalContextWindow(task?.model));
        // 使用 MCPTool 替代 BaseTool，提供专门的渲染逻辑；激活后沿用原生调用路径。
        return [
            createMcpToolset(tools, {
                task,
                loadTools,
                eagerBudget,
                callTool: async (tool, args) => {
                    const result = await this.callWorker('callMcpTool', tool.serverId, tool.name, args);
                    if (result.status !== 'ok') throw new Error(result.message || t('error.toolCallFailed'));
                    return result.data as string;
                }
            })
        ];
    }

    async getSkills(): Promise<Skill[]> {
        const mcpManageSkill = Skill.parseMd(MANAGE_MCP_SKILL);
        const mcpManageToolset = new BaseToolset('mcp-manage');

        mcpManageToolset.addTool(new InstallMcpServerTool(this));
        mcpManageToolset.addTool(new ListMcpServersTool(this));
        mcpManageToolset.addTool(new UpdateMcpServerTool(this));
        mcpManageToolset.addTool(new ReconnectMcpServerTool(this));
        mcpManageToolset.addTool(new DeleteMcpServerTool(this));
        mcpManageToolset.addTool(new ToggleMcpServerTool(this));
        mcpManageToolset.addTool(new ImportMcpServersFromJsonTool(this));
        mcpManageToolset.addTool(new ListMcpRegistriesTool(this));
        mcpManageToolset.addTool(new SearchMcpRegistryTool(this));
        mcpManageToolset.addTool(new GetMcpRegistryEntryTool(this));
        mcpManageToolset.addTool(new InstallMcpServerFromRegistryTool(this));
        mcpManageSkill.toolsets = [mcpManageToolset];
        return [mcpManageSkill];
    }

    /**
     * 获取应用能够注册的事件
     */
    async getSupportedEvents(): Promise<EventDecl[]> {
        return [
            {
                eventName: 'serversUpdated',
                eventDescription: t('appEvent.serversUpdated')
            },
            {
                eventName: 'registriesChanged',
                eventDescription: t('appEvent.registriesChanged')
            }
        ];
    }

    async beforeExit(): Promise<void> {
        this.disposeProviderListener();
    }
}
