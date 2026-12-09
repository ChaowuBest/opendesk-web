# OpenDesk 配置文件设计文档

## 概述

OpenDesk 使用一套集中式的配置管理系统，用于管理 AI 模型提供商、模型配置以及各应用程序的自定义配置。配置文件以 JSON 格式存储在用户数据目录中，通过 Zod schema 进行类型验证。

## 配置文件存储位置

配置文件存储在用户数据目录下的 `setting.json` 文件中：

- **Windows**: `%APPDATA%/opendesk/setting.json`
- **Linux/macOS**: `~/.opendesk/setting.json`

相关目录由 [`getOpendeskDirectory()`](src/main/utils/setting.ts:263) 函数管理，该函数还会自动创建以下子目录：

- `logs/` - 日志目录（通过 [`getLogDirectory()`](src/main/utils/setting.ts:299) 获取）
- `tasks/` - 任务目录（通过 [`getTaskDirectory()`](src/main/utils/setting.ts:306) 获取）
- `apps/` - 各应用的数据目录

## 配置 Schema 结构

配置 Schema 由 [`getSettingSchema()`](src/main/utils/setting.ts:36) 函数定义，包含以下核心部分：

### 1. 全局模型配置

| 字段                           | 类型   | 描述                           | 默认值 |
| ------------------------------ | ------ | ------------------------------ | ------ |
| `default_model`                | string | 对话等场景中使用的默认模型     | `""`   |
| `default_intent_parsing_model` | string | 意图解析中使用的多模态模型     | `""`   |
| `default_embedding_model`      | string | 知识库、检索使用的向量嵌入模型 | `""`   |
| `default_reranker_model`       | string | 检索结果重排序中使用的模型     | `""`   |
| `default_vision_model`         | string | 图片记忆提取中使用的多模态模型 | `""`   |

### 2. 提供商配置 (`providers`)

提供商配置是一个数组，每个提供商包含：

```javascript
const ProviderSchema = z.object({
    name: z.string().default('openrouter'), // 模型提供商名称
    provider_type: z.enum(['openai', 'openai-response', 'anthropic']).default('openai'), // openai 为 Chat Completions（旧配置默认），openai-response 为 Responses API
    base_url: z.string().default('https://openrouter.ai/api/v1'), // API 地址
    api_key: z.string().default(''), // API 密钥
    no_proxy: z.boolean().default(false) // 是否禁用代理
});
```

### 3. 模型配置 (`models`)

模型配置是一个数组，每个模型包含：

```javascript
const ModelSchema = z.object({
    alias: z.string().default('model_alias'), // 本地配置中使用的名称
    provider_name: z.string().default('openrouter'), // 模型提供商
    model_name: z.string().default('google/gemini-2.5-flash') // 提供商一侧的名称
});
```

### 4. 网络代理配置 (`network_config`)

网络代理配置控制 OpenDesk 的两个网络出口：Electron fetch（LLM 请求）和命令行子进程（Agent 工具 executeBash/PowerShell/Zsh）。

```javascript
const NetworkConfigSchema = z.object({
    no_ssl: z.boolean().default(false), // 是否禁用 TLS 校验
    use_proxy: z.enum(['system', 'custom', 'none']).default('none'),
    custom_proxy_addr: z.string().default(''), // use_proxy='custom' 时的代理地址
    no_proxy: z.string().default('') // 自定义 no_proxy 列表（逗号分隔）
});
```

#### `use_proxy` 三档语义

| 值       | Electron fetch（LLM）                                      | 命令行子进程（Agent 工具）                                 |
| -------- | ---------------------------------------------------------- | ---------------------------------------------------------- |
| `none`   | Chromium `mode: 'direct'`，不走代理                        | 清空 `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY`                 |
| `system` | Chromium `mode: 'system'`（Windows/macOS 读注册表/scutil） | 读系统代理 API，注入 `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY` |
| `custom` | Chromium `mode: 'fixed_servers'`，用 `custom_proxy_addr`   | 注入 `custom_proxy_addr` 到 `HTTP_PROXY`/`HTTPS_PROXY`     |

#### 命令行子进程的代理环境变量映射

`network_config` 解析为标准代理环境变量后注入到子进程：

| `use_proxy` | 平台        | 代理来源                            | `HTTP_PROXY`/`HTTPS_PROXY` | `NO_PROXY`                |
| ----------- | ----------- | ----------------------------------- | -------------------------- | ------------------------- |
| `none`      | 所有        | 无                                  | 清空                       | 清空                      |
| `custom`    | 所有        | `custom_proxy_addr`                 | `custom_proxy_addr`        | `network_config.no_proxy` |
| `system`    | OpenHarmony | ArkTS `getDefaultHttpProxy()` 桥接  | `http://host:port`         | `exclusionList` 逗号分隔  |
| `system`    | Windows     | 注册表 `HKCU\...\Internet Settings` | `http://host:port`         | `ProxyOverride` 转逗号    |
| `system`    | macOS       | `scutil --proxy`                    | `http://host:port`         | `ExceptionsList` 逗号分隔 |
| `system`    | Linux       | `process.env.HTTP_PROXY` 透传       | env 值                     | `process.env.NO_PROXY`    |

注入采用**方案 network_config 优先覆盖**：子进程 env 中已有的 `HTTP_PROXY` 会被 `network_config` 解析的值无条件覆盖。大小写双写（`HTTP_PROXY`/`http_proxy`）兼容 curl/wget/Node fetch。

#### 缓存与刷新

命令行子进程的代理变量由 [`buildChildProcessEnv()`](src/main/utils/shellExec.ts:532) 同步注入，代理来源由 30s TTL 缓存提供（[`proxy-env.ts`](src/main/utils/proxy-env.ts)）：

- **启动预热**：Electron GUI 启动时立即刷新一次缓存
- **定时刷新**：每 30s 刷新一次，捕获系统代理变化（Windows 注册表/macOS scutil）
- **配置变更即时刷新**：GUI 设置面板保存网络配置后立即刷新，无需等 30s

验证命令行代理是否生效：

```bash
# bash/zsh
echo $HTTP_PROXY

# PowerShell
echo $env:HTTP_PROXY
```

### 5. 应用程序配置 (`applications`)

应用程序配置是一个动态扩展的对象，各应用通过 [`registerApplicationSettings()`](src/main/utils/setting.ts:157) 方法注册自己的配置 Schema。

### 6. 遥测配置 (`telemetry`)

遥测配置由 `TelemetrySchema` 统一校验。OpenTelemetry 与 Langfuse 是 `telemetry` 下两个同级协议，
可以单独启用，也可以同时启用：

```json
{
    "telemetry": {
        "opentelemetry": {
            "endpoints": [
                {
                    "name": "local-collector",
                    "url": "http://localhost:4318/v1/traces",
                    "protocol": "opentelemetry",
                    "enabled": true
                }
            ]
        },
        "langfuse": {
            "endpoints": [
                {
                    "name": "langfuse-cloud",
                    "protocol": "langfuse",
                    "enabled": true,
                    "base_url": "https://cloud.langfuse.com",
                    "public_key": "pk-lf-xxx",
                    "secret_key": "sk-lf-xxx",
                    "export_mode": "batched",
                    "flush_at": 50,
                    "flush_interval_seconds": 5
                }
            ],
            "environment": "development",
            "max_payload_chars": 20000
        }
    }
}
```

OpenTelemetry 通过 `endpoints` 配置一个或多个 OTLP HTTP Trace 端点；端点包含 `name`、`url`、
`protocol` 和 `enabled`。Langfuse 同样通过 `endpoints` 配置一个或多个端点；启用的端点需要完整的
公钥和私钥，`base_url` 为空时使用官方云服务地址。有效的 `LANGFUSE_*` 环境变量会增加一个独立端点，
不会覆盖或关闭配置文件中的端点。

两种协议默认均关闭，可在 GUI 或 TUI 的“遥测设置”中配置并热重载。它们共用进程内唯一的
OpenTelemetry Provider，通过独立的 Span Processor 隔离上报数据：普通 Span 发送到 OTLP 端点，
Langfuse Observation 只发送到 Langfuse，不会互相冲突。完整的观测范围、调用层级和环境变量说明见
[Telemetry 架构文档](telemetry.md)。

### 7. OpenCode Server 权限配置 (`permission`)

使用 `opendesk serve --use-config-permissions` 启动 OpenCode 兼容服务器后，可以在 `setting.json`
顶层配置 OpenCode 风格的权限规则：

```json
{
    "permission": {
        "*": "allow",
        "bash": {
            "rm *": "ask",
            "del *": "ask",
            "powershell -Command\"rm *": "ask",
            "cmd /c del *": "ask"
        },
        "read": {
            "*.env": "deny"
        },
        "external_directory": {
            "/storage/Users/currentUser/Documents/*": "ask"
        }
    }
}
```

当前版本支持 `bash`、`read` 和 `external_directory`，动作支持 `allow`、`ask` 和 `deny`。
顶层 `"*"` 必填，用于指定未命中具体规则时的行为；同一权限类型按声明顺序匹配，最后一条
命中的规则生效。复合 Shell 命令还会逐段检查，文件读取同时支持绝对路径和工作区相对路径。

- 未使用 `--use-config-permissions` 时，该字段只保存、不参与权限判断。
- 字段缺失、缺少顶层 `"*"`、包含不支持的权限类型或其他格式错误时，Server 继续运行并回退到当前 Mode 权限。
- `PATCH /global/config` 和 `PATCH /config` 可整体替换 `permission` 并立即影响已有任务及子任务。
- PATCH `{ "permission": null }` 会移除配置权限并立即回退到 Mode；不包含 `permission` 的 PATCH 不刷新权限。
- 空 PATCH 或 `{ "config": {} }` 会从磁盘重新读取 `setting.json`，并热重载其中的权限规则。
- 配置权限生效时，`GET /agent` 中每个 Agent 的 `permission` 为该配置按 OpenCode 规则展开后的列表；未生效时为空列表。

示例配置结构：

```json
{
    "default_model": "gemini-2.5-flash",
    "default_intent_parsing_model": "gemini-2.0-flash",
    "default_embedding_model": "text-embedding-3-small",
    "default_reranker_model": "rerank-english-v3.0",
    "default_vision_model": "gemini-2.0-flash",
    "providers": [
        {
            "name": "openrouter",
            "provider_type": "openai",
            "base_url": "https://openrouter.ai/api/v1",
            "api_key": "sk-xxx",
            "no_proxy": false
        }
    ],
    "models": [
        {
            "alias": "gemini-2.5-flash",
            "provider_name": "openrouter",
            "model_name": "google/gemini-2.5-flash"
        }
    ],
    "telemetry": {
        "opentelemetry": {
            "endpoints": [
                {
                    "name": "local-collector",
                    "url": "http://localhost:4318/v1/traces",
                    "protocol": "opentelemetry",
                    "enabled": true
                }
            ]
        },
        "langfuse": {
            "endpoints": [],
            "environment": "development",
            "max_payload_chars": 20000
        }
    },
    "applications": {
        "filemgr": {
            "root": "/home/user",
            "include_patterns": ["**/*.{txt,md}"],
            "exclude_patterns": ["**/node_modules/**"]
        },
        "mcpmgr": {
            "servers": [...]
        },
        "calendar": {
            "dataSources": {
                "outlook": {
                    "enabled": false
                }
            }
        }
    }
}
```

## Setting 类

[`Setting`](src/main/utils/setting.ts:71) 类是配置管理的核心，采用单例模式。

### 静态方法

| 方法                                                                                  | 描述                                      |
| ------------------------------------------------------------------------------------- | ----------------------------------------- |
| [`getInstance()`](src/main/utils/setting.ts:121)                                      | 获取唯一的 Setting 实例，会自动从文件加载 |
| [`clearCache()`](src/main/utils/setting.ts:131)                                       | 清除缓存的实例，强制重新加载              |
| [`updateInstanceData(data)`](src/main/utils/setting.ts:139)                           | 更新实例数据（用于 Worker 线程同步配置）  |
| [`registerApplicationSettings(application, callback)`](src/main/utils/setting.ts:152) | 注册应用程序的配置 Schema 和变更回调      |
| [`getSettingSchema()`](src/main/utils/setting.ts:247)                                 | 获取当前的配置 Schema                     |
| [`load()`](src/main/utils/setting.ts:166)                                             | 从文件系统加载配置                        |

### 实例方法

| 方法                                                                      | 描述                                   |
| ------------------------------------------------------------------------- | -------------------------------------- |
| [`getData()`](src/main/utils/setting.ts:81)                               | 获取配置数据对象                       |
| [`setData(data)`](src/main/utils/setting.ts:89)                           | 设置配置数据，会自动保存并触发变更回调 |
| [`getApplicationConfig(applicationName)`](src/main/utils/setting.ts:85)   | 获取指定应用的配置                     |
| [`getModelInstance(model_alias)`](src/main/utils/setting.ts:197)          | 根据模型别名获取 ModelInstance         |
| [`getDefaultModelInstance()`](src/main/utils/setting.ts:212)              | 获取默认模型实例                       |
| [`getDefaultEmbeddingModelInstance()`](src/main/utils/setting.ts:220)     | 获取默认嵌入模型实例                   |
| [`getDefaultRerankerModelInstance()`](src/main/utils/setting.ts:228)      | 获取默认重排序模型实例                 |
| [`getDefaultIntentParsingModelInstance()`](src/main/utils/setting.ts:239) | 获取默认意图解析模型实例               |
| [`getDefaultVisionModelInstance()`](src/main/utils/setting.ts:251)        | 获取默认视觉模型实例                   |
| [`save()`](src/main/utils/setting.ts:186)                                 | 保存配置到文件                         |

## ModelInstance 类

[`ModelInstance`](src/main/utils/setting.ts:51) 类表示一个可用的模型实例：

```javascript
class ModelInstance {
    model_name: string;   // 模型名称
    base_url: string;     // API 基础地址
    api_key: string;      // API 密钥
    no_proxy: boolean;    // 是否禁用代理
}
```

## 应用程序配置注册机制

应用程序通过继承 [`BaseApplication`](src/main/applications/base.ts:88) 类并实现静态方法 `getConfigSchema()` 来定义自己的配置：

```javascript
static getConfigSchema(): z.ZodObject<any> {
    return z.object({
        // 应用配置字段定义
    });
}
```

在应用注册时，通过 [`Setting.registerApplicationSettings()`](src/main/utils/setting.ts:152) 将应用配置 Schema 扩展到主配置中：

```typescript
// 在 ApplicationRegistry 中
Setting.registerApplicationSettings(application, () => {
    application.onConfigChanged();
});
```

当配置发生变化时，会触发注册的回调函数通知应用更新。

### 应用配置示例

#### 文件管理器 (filemgr)

定义于 [`src/main/applications/filemgr/setting.js`](src/main/applications/filemgr/setting.js:43)：

```javascript
export const FSEntrySchema = z.object({
    root: z.string().default(getHomeDirectory()),
    include_patterns: z
        .array(z.string())
        .default([
            '**/*.{txt,md}',
            '**/*.{pdf,doc,docx,ppt,pptx,xls,xlsx,csv}',
            '**/*.{json,yaml,yml,xml,html,css,js}'
        ]),
    exclude_patterns: z.array(z.string()).default(defaultExcludePatterns)
});
```

#### MCP 管理器 (mcpmgr)

定义于 [`src/main/applications/mcpmgr/app.ts`](src/main/applications/mcpmgr/app.ts:36)：

```typescript
const McpMgrConfigSchema = z.object({
    servers: z.array(McpServerConfigSchema).describe('MCP 服务配置列表').default([])
});
```

#### 日历 (calendar)

定义于 [`src/main/applications/calendar/app.js`](src/main/applications/calendar/app.js:29)：

```javascript
static getConfigSchema() {
    return z.object({
        dataSources: z.object({
            outlook: z.object({
                enabled: z.boolean().default(false).describe('是否同步 Outlook 日历数据'),
            }).optional()
        }).default({})
    });
}
```

## 配置使用场景

### 1. LLM 调用

[`LLM`](src/main/aikernel/llm.ts:14) 类使用配置获取模型实例进行各种 AI 操作：

- [`embed()`](src/main/aikernel/llm.ts:91) - 文本嵌入
- [`batchEmbed()`](src/main/aikernel/llm.ts:104) - 批量文本嵌入
- [`rerank()`](src/main/aikernel/llm.ts:135) - 检索结果重排序
- [`ask()`](src/main/aikernel/llm.ts:193) - 普通对话
- [`stream()`](src/main/aikernel/llm.ts:353) - 流式对话

### 2. 意图解析

[`IntentParser`](src/main/services/intent/parser.js:123) 使用默认意图解析模型进行多模态意图识别。

### 3. 图片分析

[`imageAnalyzeManager`](src/main/applications/recall/service/snapshot/imageAnalyzeManager.js:228) 使用默认视觉模型进行图片内容分析。

### 4. Worker 线程配置同步

Worker 线程通过消息接收主线程的配置更新：

```typescript
// 在 worker.ts 中
parentPort?.on('message', (message) => {
    if (message.type === 'updateSetting') {
        Setting.updateInstanceData(message.newSettingData);
    }
});
```

## IPC 接口

渲染进程通过以下 IPC 句柄与配置系统交互（定义于 [`src/main/main.ts`](src/main/main.ts:399)）：

| IPC 句柄                    | 描述                                |
| --------------------------- | ----------------------------------- |
| `setting:loadSettingSchema` | 加载配置 Schema（用于生成设置界面） |
| `setting:loadSettingObject` | 加载当前配置数据                    |
| `setting:saveSettingObject` | 保存配置数据                        |
| `setting:exportSettingData` | 导出配置到文件                      |

## 设置界面

渲染进程中的 [`SettingEditor`](src/renderer/components/setting.js:12) 组件提供配置编辑界面：

- 动态加载 Schema 并渲染表单
- 支持保存、导入、导出配置
- 配置变更后显示通知反馈

## 配置变更流程

1. 用户在设置界面修改配置
2. 渲染进程调用 `setting:saveSettingObject` IPC
3. 主进程调用 `Setting.setData()` 验证并保存
4. 如果应用配置发生变化，触发对应的回调函数
5. 通知 Worker 线程更新配置
6. 返回成功/失败状态给渲染进程

## 最佳实践

1. **Schema 定义**: 使用 Zod 定义配置 Schema，确保类型安全
2. **默认值**: 为所有配置字段提供合理的默认值
3. **配置隔离**: 各应用使用独立的配置命名空间（通过 bundleName）
4. **变更通知**: 注册配置变更回调以响应配置更新
5. **Worker 同步**: 在 Worker 线程中使用 `updateInstanceData()` 同步配置
