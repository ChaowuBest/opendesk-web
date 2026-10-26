# 灵感案例库技术规格

## 1. 目标与首版边界

灵感将可运行的提示词、参考文件和模板组织成案例。用户先浏览真实成果，再准备自己的任务草稿，由现有任务引擎生成成果。

首版提供三个内置案例：CSV 周报分析、会议行动项、活动落地页。支持分类、搜索、收藏、详情预览，以及准备新任务、首页对话或已有任务的草稿。其中活动落地页包含可复制、可修改的真实 HTML 模板。

首版使用主 Agent。案例保留 `recipe.agentRef` 字段，后续将实现通过该字段指定专家；当前不解析专家、不注册新 Agent，也不修改普通任务的 Agent 初始化语义。非空 `agentRef` 必须显示本地化提示，说明当前版本仍使用主 Agent，不能暗示专家已经生效。

本地和远程案例统一使用 JSON 数据契约。首版只加载应用内置目录；远程 provider、远程源配置界面、下载缓存、社区投稿和分享属于后续工作。「统一 JSON」不表示首版已具备远程下载能力。

## 2. 职责划分

功能代码集中在 `src/main/applications/inspiration/`，按运行环境和职责划分：

| 文件或目录                  | 职责                                                              |
| --------------------------- | ----------------------------------------------------------------- |
| `common.ts`、`contracts.ts` | JSON schema、解析校验，以及主进程与 Renderer 之间的请求和草稿类型 |
| `catalog.ts`、`prepare.ts`  | 读取目录、验证资源、准备模板副本与任务草稿，管理重试回执          |
| `electron.ts`、`preload.ts` | IPC 注册、技能与目标任务检查，以及受控桥接 API                    |
| `locale/`                   | 模块词表、共享翻译函数及 Renderer 语言设置适配                    |
| `renderer/`                 | 页面、样式、草稿投递、预览生命周期、首页集成和 API 类型声明       |

内置案例资源放在 `resources/main/applications/inspiration/`。Jest 测试集中于 `src/tests/ut/inspiration/`，Node runner 测试按仓库规范放在 `src/tests/ut/node/inspiration/`。

宿主仅保留必要的主进程和 preload 注册、导航入口、页面挂载以及任务创建与提交调用。主 Agent 初始化和现有输入组件仍由宿主负责。

主进程是文件系统操作的边界。Renderer 传递案例标识、用户选择的输入文件路径和文本；案例资源源目录及复制目标由主进程决定，Renderer 不自行复制模板。

`src/common/embedBrowserUse/` 继续作为通用浏览器自动化库；灵感页面和 OpenDesk 特有的预览行为不得耦合进该公共库。

## 3. 内置目录

```text
resources/main/applications/inspiration/
├── catalog.json
└── cases/
    ├── weekly-insight/
    │   ├── manifest.json
    │   └── assets/
    ├── meeting-follow-up/
    │   ├── manifest.json
    │   └── assets/
    └── landing-page/
        ├── manifest.json
        └── assets/
```

每个案例是独立目录，包含一个 `manifest.json` 和普通资源文件。HTML、CSV、Markdown、样式等资源不嵌入 JSON。内置案例目录只读，套版必须在运行目录的副本上进行。

运行时以 `app.getAppPath()` 为应用根目录，读取其下的 `resources/main/applications/inspiration/`。开发态根目录是项目目录，安装包中是 `app.asar`；electron-vite 不会将主进程 `publicDir` 复制到 `dist/main`，不能从编译后的脚本目录推导案例资源位置。

`catalog.json` 只维护索引：

```json
{
    "schemaVersion": 1,
    "cases": [
        {
            "id": "landing-page",
            "version": 1,
            "manifest": "cases/landing-page/manifest.json"
        }
    ]
}
```

目录中的 `id`、`version` 必须与对应 manifest 一致；同一目录不允许重复案例 ID。索引不重复维护标题或描述，以免更新时发生内容漂移。

## 4. JSON 契约

### 4.1 版本和本地化

- `schemaVersion` 是协议版本，首版为 `1`。未知版本应报告不兼容，不尝试按现有字段猜测执行。
- `version` 是单个案例的正整数版本。修改执行配方、输入要求或模板内容时更新它，用于追踪任务使用的案例来源。
- `id` 使用稳定的 kebab-case 标识，不能随展示名称变化。
- `title`、`description`、`recipe.prompt`、预览标题和输入标签使用 `zh-CN`、`en-US` 本地化对象。
- 作者名称是内容署名；案例 ID、资源路径、技能引用和错误代码是协议数据，不按界面语言翻译。
- JSON 不支持注释。字段约定写入 TypeScript schema 的注释或描述及本规格，不在 JSON 中增加伪注释字段。

### 4.2 案例字段

| 字段                   | 类型与语义                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------ |
| `schemaVersion`        | 固定为 `1`                                                                           |
| `id`                   | 案例唯一 ID                                                                          |
| `version`              | 正整数案例版本                                                                       |
| `kind`                 | `recipe` 或 `template`                                                               |
| `title`、`description` | 中英文本地化对象                                                                     |
| `category`             | `analysis`、`productivity` 或 `website`                                              |
| `author`               | `{ name, source }`，`source` 为 `builtin` 或 `remote`                                |
| `preview.files`        | 预览资源列表，每项有 `path`、`type`、本地化 `title`                                  |
| `recipe.prompt`        | 中英文任务提示词                                                                     |
| `recipe.agentRef`      | 可选字符串或 `null`，默认 `null`；仅为后续专家选择预留                               |
| `recipe.skills`        | `{ bundleName, name }` 引用列表，默认空列表                                          |
| `inputs`               | 输入要求，含 `id`、`type`、本地化 `label`、`required`，可选 `accept` 和 `samplePath` |
| `outputs`              | 预期产物列表，含 `path`、`type`，可选 `preview: "browser"`                           |
| `template`             | 套版案例的 `entry` 和 `files`                                                        |

预览类型为 `html`、`markdown`、`text` 或 `csv`；输入类型为 `file` 或 `text`；输出类型为 `html`、`markdown`、`csv` 或 `text`。

`inputs[].samplePath` 用于随案例提供可直接试用的样例。界面应说明它是示例资料，用户可以在草稿阶段替换为自己的内容。`outputs` 表示预期成果，不等同于已经存在的任务产物。

`kind: "template"` 必须带 `template`。`template.files` 显式列出每个文件，首版不接受目录项或通配符；`template.entry` 必须属于这个列表。这样复制范围由经过校验的 manifest 确定。

示例：

```json
{
    "schemaVersion": 1,
    "id": "landing-page",
    "version": 1,
    "kind": "template",
    "title": {
        "zh-CN": "快速做一个活动落地页",
        "en-US": "Create a campaign landing page"
    },
    "description": {
        "zh-CN": "基于真实网页模板替换品牌、文案和素材。",
        "en-US": "Customize a working webpage template with your brand, copy, and assets."
    },
    "category": "website",
    "author": {
        "name": "cben-666",
        "source": "builtin"
    },
    "preview": {
        "files": [
            {
                "path": "assets/index.html",
                "type": "html",
                "title": {
                    "zh-CN": "活动页面",
                    "en-US": "Campaign page"
                }
            }
        ]
    },
    "recipe": {
        "prompt": {
            "zh-CN": "基于提供的网页模板替换品牌、文案和素材，保持页面结构。",
            "en-US": "Customize the supplied webpage template while preserving its structure."
        },
        "agentRef": null,
        "skills": []
    },
    "inputs": [],
    "outputs": [
        {
            "path": "template/assets/index.html",
            "type": "html",
            "preview": "browser"
        }
    ],
    "template": {
        "entry": "assets/index.html",
        "files": ["assets/index.html"]
    }
}
```

### 4.3 本地与远程共用规则

无论内容来自本地文件还是后续远程 provider，都先解析 JSON，再通过同一套 schema 得到共享类型，随后才进入详情和执行流程。不得按来源绕过版本、路径或依赖验证。

资源路径是相对于案例目录的路径，不是本机绝对路径。后续远程 provider 应将完整案例包验证并落入受控缓存，再交给现有资源准备逻辑；不能把远程 URL 直接当作本地文件路径。远程获取的认证、更新策略和来源可信度另行设计，不通过 `author.source` 自动授予执行权限。

## 5. 列表与详情

侧栏展开和收起时都通过「应用 → 灵感」进入，不再设置独立的侧栏按钮。新任务页快捷入口位于「为你推荐」内容框底部的独立页脚，上方列表在剩余区域内滚动；窄窗口下文案可换行，入口不随列表内容滚走。其他分类和文件搜索不显示此入口，返回推荐页后恢复。短窗口下推荐面板整体收起时，仍可从「应用」菜单进入灵感。

列表提供分类、文本搜索和收藏筛选。首版收藏以案例 ID 列表保存在 renderer 的 `localStorage`，与案例内容分开保存；收藏操作不能改写打包的 `catalog.json` 或 `manifest.json`。

详情包含成果预览、作者、输入要求、预期输出、技能依赖和可编辑的任务说明。预览切换不创建任务、不调用模型。

HTML 预览使用不带 `allow-scripts` 的 sandbox iframe，并通过 CSP 阻止网络请求，禁止脚本执行、表单提交和顶层导航，不把预览文档接入 Electron/Node 能力。Markdown 和纯文本预览不能把源内容作为未经清理的 HTML 注入宿主页面。案例文件名和错误内容同样按文本渲染。

首版网页模板应自包含，预览不依赖外部网络资源。相对资源若需要转换供预览使用，必须通过主进程路径检查；详情预览只读取声明的案例资产。

## 6. 准备任务与网页套版

三种入口都准备可编辑草稿，浏览案例或准备草稿不会自动发送模型请求。用户可以检查提示词和附件，再使用现有输入框提交。

| 入口       | 目标                                              |
| ---------- | ------------------------------------------------- |
| 做同款     | 创建在本机运行、使用主 Agent 的普通任务并填入草稿 |
| 发送到对话 | 填入首页输入框草稿，提交时创建本机任务            |
| 发送到任务 | 选择待机中的现有本机主 Agent 任务并填入草稿       |

准备流程：

1. 按案例 ID 从已验证目录获取 manifest，检查协议版本和文件资源。
2. 以 `{ bundleName, name }` 精确检查技能依赖；缺失、禁用或当前 Agent 无法访问时统一返回 `skillUnavailable`，不按同名技能任意替代，也不自动安装远程技能。
3. 将案例提供的样例输入或用户选择的本地文件复制到受控运行目录。首版内置案例默认使用自带样例完成试用；详情页可以选择自己的文件，并在准备前检查必需输入。文本输入按输入标签加入任务上下文。
4. 套版案例复制明确列出的模板文件并保持相对目录关系。
5. 生成提示词、文件路径和案例来源信息，按所选入口创建任务或填入目标输入框的草稿。
6. 用户检查并提交草稿，沿用现有任务执行、权限和模型选择逻辑。
7. 任务生成实际成果后，使用现有任务产物和 HTML 浏览器预览入口查看。

运行目录组织为：

```text
{getOpendeskDirectory()}/inspiration/runs/{requestId}/
├── inspiration.json
├── inputs/
└── template/
```

`inspiration.json` 保存案例 ID、版本及 `agentRef` 等来源信息，便于定位使用了哪一版配方。新建任务将运行目录作为工作区；首页对话和已有任务通过绝对路径引用此目录中的副本，提交时沿用 `attachFiles` 的文件授权机制。不得因此扩大现有任务的全局文件权限。

附件授权只覆盖具体文件的读取，不能据此认为整个模板目录都已授权。写入副本或访问其他资源仍遵循既有任务权限和审批流程。首版网页采用单个自包含 HTML 文件，以减少跨文件依赖。

因为运行目录和输入副本位于本机，首页灵感草稿也使用本机执行，并向用户显示这一约束。提交时用单次任务的 `localOnly` 选项覆盖远程节点选择，不修改全局默认节点。通过持久化的准备目录与当前 Prompt／附件引用识别灵感草稿，切走再回首页仍保留约束；用户完全替换为无关内容后，不再限制该草稿的执行节点。

`agentRef` 的保留不改变执行 Agent。未来实现专家支持时，在主进程任务初始化服务解析该字段，并单独定义权限和兼容性检查。

网页套版必须复制真实源文件，不仅把预览截图和 Prompt 发送给模型。模型读取运行目录中的副本并修改，不能覆写内置案例文件。复制后的资源引用应仍可解析；生成结果不能覆盖其他任务或用户原有文件。

活动落地页在 `template/assets/index.html` 副本上原位修改，预期输出和自动预览使用同一路径。任务从 `running` 转为正常的 `stopped` 状态后打开当前 HTML；`waiting` 是初始或等待状态，不表示已经完成。若任务在后台，则等用户切回后再打开，不能抢占当前页面。预览状态保存在本地，renderer 重启后可以恢复；首页提交通过新建任务事件关联准备好的模板附件。自动打开文件不代表模型成果已经通过质量验证，手动停止的任务也可能只有部分修改。

## 7. 校验与错误恢复

### 7.1 路径边界

- manifest 路径限制在目录根内；预览、样例和模板路径限制在对应案例目录内。
- 拒绝绝对路径、盘符、UNC 路径、`..` 越界及不符合约定的路径分隔方式。
- 检查规范化路径和真实路径，防止符号链接或目录联接将读取范围引向案例目录之外。
- 模板资源必须存在且为普通文件；缺失或目录项不能默默跳过。
- 复制目标必须位于本次操作的受控运行目录，不能信任 renderer 提交的任意目标路径。

### 7.2 操作状态

界面应区分加载、可操作、准备中、准备失败等状态。准备期间禁用重复触发入口，避免同一次操作连续创建多个任务；后续成功完成后，用户可以主动再次创建独立任务。同一请求 ID 的失败重试复用已准备的运行目录和任务，renderer 也按请求 ID 与目标输入框记录投递，防止重试时重复追加 Prompt。

资源缺失、无效 JSON、协议不兼容、依赖不可用、复制失败或任务草稿创建失败时，应保留当前案例和用户输入，显示可理解的本地化原因，并允许用户修正后重试。主进程日志可以保留技术详情，界面不能直接展示未经翻译的内部异常字符串。

操作成功前不能清空现有草稿或把附件挂到不相关任务。失败后产生的临时文件不能被作为完整案例继续执行；后续重试只能复用已确认完整的准备结果。

填入任务草稿前必须等待输入组件绑定目标任务，并完成原有草稿恢复。新内容追加到现有草稿，不能覆盖用户已输入的文本。若导航后填入失败，恢复原灵感详情组件及编辑内容，显示本地化错误并允许重试。`localStorage` 不可用时，当前会话的草稿投递仍应可用，但不能承诺重启后的状态恢复。

## 8. 测试与验收

按测试先行方式建立以下测试，再实现对应业务。Jest 测试放在 `src/tests/ut/**/*.test.ts`；使用 `node:test` 的文件放在 `src/tests/ut/node/**/*.test.{js,ts}`，源码相对导入保留 `.js` 后缀。

| 场景         | 验收要点                                                                             |
| ------------ | ------------------------------------------------------------------------------------ |
| JSON 契约    | 三个内置案例通过共享 schema；无效版本、重复 ID、索引版本不一致和非法字段失败         |
| 预留专家     | `agentRef` 缺省、空值、非空均有明确语义；非空不触发 Agent 切换                       |
| 资源校验     | 缺文件、绝对路径、父目录越界、符号链接越界和非法模板入口被拒绝                       |
| 目录与状态   | 分类、搜索、收藏正确；刷新后收藏可恢复且不修改案例内容                               |
| 只读预览     | HTML 脚本不执行，文本不注入宿主，预览不启动模型请求                                  |
| 草稿准备     | Prompt、参考文件、案例来源正确关联到所选的新任务、首页或待机任务；用户提交前不执行   |
| 技能依赖     | 按 bundle 和名称匹配，缺失或不可用时提供可恢复错误                                   |
| 网页套版     | 复制真实 HTML 及声明资源，相对引用有效，源文件保持不变                               |
| 重复与失败   | 准备中重复点击不创建重复任务；失败保留输入并能重试                                   |
| 预览生命周期 | `running → stopped` 后预览；后台不抢焦点；切回和重启后恢复；失败和再次运行不提前预览 |
| 本地化       | 中英文按钮、状态、输入标签、依赖提示和错误提示均有对应文案                           |

完成实现后运行：

```bash
npm test
npm run build-cli
npm run build
```

如使用 Node runner，运行相关 `npm run test:node` 测试。人工验收应从侧栏进入灵感页，分别试用三个案例；其中网页案例至少验证预览、复制、编辑草稿、生成和打开成果的完整路径。若模型未配置，只能确认到草稿准备，不应把模型生成标记为已验证。
