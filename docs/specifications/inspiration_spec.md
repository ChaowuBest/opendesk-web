# 灵感案例库技术规格

## 1. 目标与首版边界

灵感将可运行的提示词、参考文件和模板组织成案例。用户先浏览真实成果，再准备自己的任务草稿，由现有任务引擎生成成果。

应用不内置案例资源，案例内容统一从社区远端目录获取（当前源为 GitCode release 上的案例包）。页面支持分类、搜索、收藏、详情预览，以及准备新任务、首页对话或已有任务的草稿；套版案例包含可复制、可修改的真实文件模板。

案例统一使用主 Agent 执行，标准中没有指定执行 Agent 的字段：不解析专家、不注册新 Agent，也不修改普通任务的 Agent 初始化语义。

本地和远程案例统一使用 JSON 数据契约。生产包不携带案例，应用内置目录保留加载机制但索引为空；案例内容由社区 provider 从远端目录获取、校验并安装到用户数据目录的缓存，再与内置目录合并加载。社区投稿和分享属于后续工作。

## 2. 职责划分

功能代码集中在 `src/main/applications/inspiration/`，按运行环境和职责划分：

| 文件或目录                                  | 职责                                                                     |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| `common.ts`、`contracts.ts`                 | JSON schema、解析校验，以及主进程与 Renderer 之间的请求和草稿类型        |
| `catalog.ts`、`prepare.ts`                  | 读取目录、验证资源、准备模板副本与任务草稿，管理重试回执                 |
| `community.ts`                              | 社区清单加载与断网兜底缓存、缩略图抓取与缓存、案例下载校验安装及使用记录 |
| `preview-manager.ts`、`preview-protocol.ts` | `web` / `command` 预览进程的启动、心跳与回收，以及运行态预览的自定义协议 |
| `electron.ts`、`preload.ts`                 | IPC 注册、技能与目标任务检查，以及受控桥接 API                           |
| `locale/`                                   | 模块词表、共享翻译函数及 Renderer 语言设置适配                           |
| `renderer/`                                 | 页面、样式、草稿投递、预览生命周期、首页集成和 API 类型声明              |

应用内置目录位于 `resources/main/applications/inspiration/`，生产包中仅保留空的 `catalog.json`；测试使用的案例资源放在 `src/tests/ut/inspiration/fixtures/`。Jest 测试集中于 `src/tests/ut/inspiration/`，Node runner 测试按仓库规范放在 `src/tests/ut/node/inspiration/`。

宿主仅保留必要的主进程和 preload 注册、导航入口、页面挂载以及任务创建与提交调用。主 Agent 初始化和现有输入组件仍由宿主负责。

主进程是文件系统操作的边界。Renderer 传递案例标识、用户选择的输入文件路径和文本；案例资源源目录及复制目标由主进程决定，Renderer 不自行复制模板。

`src/common/embedBrowserUse/` 继续作为通用浏览器自动化库；灵感页面和 OpenDesk 特有的预览行为不得耦合进该公共库。

## 3. 案例目录组织

每个案例是一个独立目录，目录内包含一个 `manifest.json`（契约见 4.2）和若干普通资源文件；HTML、CSV、Markdown、样式等资源不嵌入 JSON，manifest 中声明的路径一律是相对案例目录根的路径。资源文件可按需组织子目录（如 `assets/`），路径必须满足 7.1 的边界约束。案例目录按只读对待，套版必须在运行目录的副本上进行。

案例目录有两种来源，形态完全一致，加载与校验共用同一套 schema：

```text
{案例根}/cases/
├── landing-page/            # 一个案例一个目录，目录名即案例 id
│   ├── manifest.json        # 案例契约（见 4.2）
│   ├── channel.json         # 仅社区安装时由主进程写入（见 5.1），作者打包不应包含
│   └── assets/              # 资源文件，子目录组织由作者决定
│       ├── index.html
│       └── brand-brief.md
└── weekly-insight/
    ├── manifest.json
    └── assets/
        └── sample.csv
```

- 内置目录：`resources/main/applications/inspiration/`，运行时以 `app.getAppPath()` 为根定位（开发态是项目目录，安装包是 `app.asar`；electron-vite 不会将主进程 `publicDir` 复制到 `dist/main`，不能从编译后的脚本目录推导案例资源位置）。生产包当前不内置案例，仅保留空索引的加载机制。
- 社区缓存：`{用户数据目录}/inspiration/community/`，由社区 provider 下载归档压缩包、校验并安装（见 4.4），与内置目录合并加载。

内置目录的 `catalog.json` 只维护索引，条目含 `id`、`version` 和 manifest 相对路径；条目 `id`、`version` 必须与对应 manifest 一致，同一目录不允许重复案例 ID，索引不重复维护标题或描述，以免更新时发生内容漂移。社区缓存没有索引文件，安装时按「清单条目 ↔ 包内 manifest」直接校验（见 4.3、4.4）；`channel.json` 记录安装来源渠道（见 5.1），是安装时生成的运行时数据，不属于案例契约。

## 4. JSON 契约

### 4.1 版本和本地化

- `schemaVersion` 是协议版本，首版为 `1`。未知版本应报告不兼容，不尝试按现有字段猜测执行。字段调整不升级版本号，也不兼容旧格式：旧格式的 `kind`、`author.source`、`preview.files`、`recipe.agentRef` 等字段按未知字段拒绝。
- `version` 是单个案例的正整数版本。修改执行配方、输入要求或模板内容时更新它，用于追踪任务使用的案例来源。
- `id` 使用稳定的 kebab-case 标识，不能随展示名称变化。
- 本地化文案（`title`、`description`、`recipe.prompt`、预览条目的 `title` 与 `description`、输入 `label`、作者与机构的 `name`）取值为 `string` 或「语言码 → 文案」映射（`InspirationLocalizedTextSchema`）。只面向单一语种时直接给字符串；使用映射时，`languages` 列出的每种语言都必须有文案——该约束由校验脚本 `scripts/validate-inspiration-cases.ts` 在发布前检查，运行态保持宽松，个别语种漏译不会导致案例不可用。映射允许出现 `languages` 之外的语种键，至多 20 项。
- 按界面语言取文案（`localizeInspirationText`）的顺序：精确匹配界面语言 → 同主语言的语种 → `en-US` → `languages` 中首个有文案的语言 → 映射中的首项。语言码比较不区分大小写。
- 案例通过 `languages` 字段声明其支持的语言（见 4.5）。本地化文案只决定界面文案按哪种语言展示，`languages` 描述案例内容本身可用的语言，两者语义不同、相互独立。
- 作者名称是内容署名；案例 ID、资源路径、技能引用和错误代码是协议数据，不按界面语言翻译。
- JSON 不支持注释。字段约定写入 TypeScript schema 的注释或描述及本规格，不在 JSON 中增加伪注释字段。

### 4.2 案例字段（manifest.json）

manifest 是案例契约的权威描述（`InspirationCaseSchema`），未知字段一律拒绝。顶层字段：

| 字段             | 类型与约束                                                | 语义                                                                              |
| ---------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `schemaVersion`  | 固定 `1`                                                  | 协议版本，未知版本报告不兼容                                                      |
| `id`             | kebab-case（`^[a-z0-9]+(?:-[a-z0-9]+)*$`），至多 100 字符 | 案例唯一 ID，决定安装目录名，不能随展示名称变化                                   |
| `version`        | 正整数                                                    | 案例版本；修改配方、输入要求或模板内容时更新，用于追踪任务使用的案例来源          |
| `title`          | 本地化文案（见 4.1）                                      | 展示名称                                                                          |
| `description`    | 本地化文案                                                | 展示描述                                                                          |
| `category`       | 9 值枚举（见下）                                          | 目录分类；缺省或不在枚举中的值解析为 `other`                                      |
| `languages`      | 语言码数组，1–10 项、不重复，缺省 `["zh-CN"]`（见 4.5）   | 案例内容本身可用的语言                                                            |
| `author`         | `{ name, homepage? }`，`name` 为本地化文案                | `name` 是内容署名；`homepage` 为可选的 http(s) 主页地址                           |
| `institution`    | `{ name, homepage? }`（可选），与 `author` 平级           | 机构署名，字段约束同 `author`；没有案例级主页字段                                 |
| `previewEntries` | 1–20 项，按 `type` 区分（开放联合，见下）                 | 详情页预览条目：当前版本支持 `file`、`web`、`command`，未知类型按「暂不支持」展示 |
| `recipe`         | 见下                                                      | 执行配方                                                                          |
| `inputs`         | 0–20 项                                                   | 输入要求，套版案例可为空数组                                                      |
| `outputs`        | 1–20 个路径字符串，至少 1 项                              | 预期产物列表，表示预期成果而非已存在的任务产物；只写路径，格式由扩展名推断        |
| `template`       | `{ entry, files }`（可选）                                | 套版模板；带 `template` 的案例即套版案例，不再单独声明 `kind`                     |

嵌套字段：

| 字段                                 | 类型与约束                                     | 语义                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------ | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `previewEntries[].type`              | `file`、`web` 或 `command`（开放联合）         | 预览方式：案例包内文件、内嵌显示的本地网页、点击后才执行的命令；其他类型留给后续扩展，运行态按「暂不支持」展示，发布前校验脚本拒绝                                                                                                                                                                                                            |
| `previewEntries[].title`             | 本地化文案                                     | 预览标签                                                                                                                                                                                                                                                                                                                                      |
| `previewEntries[].description`       | 本地化文案                                     | 预览说明                                                                                                                                                                                                                                                                                                                                      |
| `previewEntries[].path`              | 资源路径（见 7.1），仅 `file`                  | 相对案例目录的预览文件，预览方式按扩展名推断：`html`/`htm` 按运行态网页预览；`md`/`markdown` 按富文本渲染；`txt`/`text`/`log`/`json` 按纯文本预览，`csv` 由 GenOffice Sheets 只读预览；`png`/`jpg`/`jpeg`/`gif`/`webp`/`bmp` 以内嵌图片展示，`pptx`、`xlsx`、`docx`、`pdf` 由 Office 控件只读预览。其余扩展名（含可内嵌脚本的 `svg`）校验拒绝 |
| `previewEntries[].interpreter`       | `node` 或 `python`，仅 `web`、`command`        | 启动脚本所用的解释器                                                                                                                                                                                                                                                                                                                          |
| `previewEntries[].args`              | 命令行字符串，1–2000 字符，仅 `web`、`command` | 按引号切分后不经 shell 执行；`web` 与 `command` 条目都会分配端口，占位符只能是 `${HOST}`、`${PORT}`                                                                                                                                                                                                                                           |
| `previewEntries[].previewUrl`        | http 回环地址，仅 `web`                        | 服务就绪后内嵌显示的页面地址，可引用 `${HOST}`、`${PORT}`                                                                                                                                                                                                                                                                                     |
| `recipe.prompt`                      | 本地化文案                                     | 任务提示词                                                                                                                                                                                                                                                                                                                                    |
| `recipe.skills[].{bundleName, name}` | 至多 20 项                                     | 技能依赖，按 `{ bundleName, name }` 精确匹配                                                                                                                                                                                                                                                                                                  |
| `inputs[].id`                        | 条目内互不相同                                 | 输入标识                                                                                                                                                                                                                                                                                                                                      |
| `inputs[].type`                      | `file` 或 `text`                               | 文件输入或文本输入                                                                                                                                                                                                                                                                                                                            |
| `inputs[].label`                     | 本地化文案                                     | 输入标签                                                                                                                                                                                                                                                                                                                                      |
| `inputs[].required`                  | 布尔值                                         | 是否必需输入                                                                                                                                                                                                                                                                                                                                  |
| `inputs[].accept`                    | 扩展名数组，如 `[".md", ".txt"]`（可选）       | 文件输入的选择过滤                                                                                                                                                                                                                                                                                                                            |
| `inputs[].samplePath`                | 资源路径（可选）                               | 随案例提供、可直接试用的样例输入；界面应说明它是示例资料，用户可以在草稿阶段替换为自己的内容                                                                                                                                                                                                                                                  |
| `outputs[]`                          | 资源路径（见 7.1），条目内互不相同             | 预期产物路径；不再声明 `type`，格式由扩展名推断                                                                                                                                                                                                                                                                                               |
| `template.entry`                     | 必须属于 `template.files`                      | 套版主文件（如网页入口 HTML）                                                                                                                                                                                                                                                                                                                 |
| `template.files`                     | 1–100 项资源路径，互不相同                     | 显式列出的复制范围；首版不接受目录项或通配符，复制范围由经过校验的 manifest 确定                                                                                                                                                                                                                                                              |

字段间的约束由 schema 整体校验：`template.entry` 必须属于 `template.files`；`required` 为 `true` 的输入必须声明 `samplePath`；`inputs[].id`、`outputs`、`template.files` 各自不得重复。所有资源路径统一遵守 7.1 的边界（拒绝绝对路径、`..`、盘符、控制字符、Windows 保留名等）。

官方归档 `landing-page` 案例的完整 manifest（真实样例，与 4.3 清单条目及归档 zip 内容一一对应）：

```json
{
    "schemaVersion": 1,
    "id": "landing-page",
    "version": 1,
    "title": {
        "zh-CN": "把一个想法变成落地页",
        "en-US": "Give your next idea a landing page"
    },
    "description": {
        "zh-CN": "套用一份完整网页模板，替换品牌和文案，快速做出可以打开的活动页面。",
        "en-US": "Start with a complete webpage template and replace the brand and copy to create a working campaign page."
    },
    "category": "website",
    "languages": ["en-US"],
    "author": {
        "name": "cben-666"
    },
    "previewEntries": [
        {
            "type": "file",
            "path": "assets/index.html",
            "title": {
                "zh-CN": "活动落地页",
                "en-US": "Campaign landing page"
            },
            "description": {
                "zh-CN": "套版生成的落地页效果",
                "en-US": "How the landing page looks once the template is applied"
            }
        }
    ],
    "recipe": {
        "prompt": {
            "zh-CN": "请基于工作区中提供的 template/assets/index.html 网页模板和品牌简报制作活动落地页。先阅读源文件，保留模板的页面结构、响应式布局、字体层级、配色关系及卡片样式，根据简报替换品牌、标题、活动介绍和行动按钮文案。不要从头重写页面。保持所有样式内嵌、无需安装依赖或访问外网，并确保窄屏可用。直接修改并保存 template/assets/index.html，不另建同名文件。链接和活动信息未提供时使用页内锚点或明确的占位说明，不虚构联系方式。用简体中文撰写，完成后说明修改项与需要用户确认的内容，并预览修改后的网页。",
            "en-US": "Build a campaign landing page using the supplied template/assets/index.html template and brand brief in the workspace. Read the source first. Preserve the page structure, responsive layout, typography hierarchy, color relationships, and card styles; replace the brand, headline, campaign description, and calls to action using the brief. Modify the template rather than rebuilding it. Keep all styles inline, require no packages or network access, and support narrow screens. Save changes directly to template/assets/index.html without creating a separate copy. Use in-page anchors or explicit placeholders when links or event details are absent; never invent contact information. Write in English, then summarize the changes, any details requiring confirmation, and preview the updated webpage."
        },
        "skills": []
    },
    "inputs": [
        {
            "id": "brand-brief",
            "type": "file",
            "label": {
                "zh-CN": "品牌与活动简报",
                "en-US": "Brand and campaign brief"
            },
            "required": true,
            "accept": [".md", ".txt"],
            "samplePath": "assets/brand-brief.md"
        }
    ],
    "template": {
        "entry": "assets/index.html",
        "files": ["assets/index.html"]
    },
    "outputs": ["template/assets/index.html"]
}
```

`web` 与 `command` 条目不带 `path`，改为声明启动命令。示例（仅示意字段，非官方归档内容）：

```json
[
    {
        "type": "web",
        "title": { "zh-CN": "交互式图表", "en-US": "Interactive chart" },
        "description": { "zh-CN": "案例脚本启动的本地网页", "en-US": "Local page served by the case script" },
        "interpreter": "node",
        "args": "server.js --port ${PORT}",
        "previewUrl": "http://${HOST}:${PORT}/"
    },
    {
        "type": "command",
        "title": { "zh-CN": "打开示例报表", "en-US": "Open the sample report" },
        "description": {
            "zh-CN": "用案例自带的脚本打开生成的报表",
            "en-US": "Opens the generated report with the script shipped in the case"
        },
        "interpreter": "python",
        "args": "scripts/open_report.py"
    }
]
```

### 4.3 社区清单 catalog.json

社区来源就是一份托管在 http(s) 地址上的清单 `catalog.json`（渠道见 5.1）。官方来源为 GitCode release 归档（`INSPIRATION_COMMUNITY_CATALOG_URL`）。清单是列表页的唯一数据源：卡片、分类、搜索与语言筛选都只读清单，不下载压缩包；详情与安装才按 `downloadUrl` 取包内 manifest。

顶层结构（`InspirationCommunityCatalogSchema`）：`schemaVersion` 固定 `1`；`cases` 为条目数组，至多 1000 项，条目 `id` 不得重复。单条目解析失败时按加载策略跳过并告警，不让整个清单不可用。

条目字段（`InspirationCommunityCaseEntrySchema`）：

| 字段           | 类型与约束                                                                | 语义                                                                  |
| -------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `id`           | kebab-case（`^[a-z0-9]+(?:-[a-z0-9]+)*$`），至多 100 字符                 | 案例唯一 ID，与包内 manifest 一致                                     |
| `version`      | 正整数                                                                    | 案例版本，与包内 manifest 一致                                        |
| `title`        | 本地化文案（见 4.1）                                                      | 卡片标题，镜像 manifest 的 `title`                                    |
| `description`  | 本地化文案                                                                | 卡片描述，镜像 manifest 的 `description`                              |
| `category`     | 9 值枚举（同 4.2）；缺省或不在枚举中的值解析为 `other`                    | 卡片分类，镜像 manifest 的 `category`                                 |
| `languages`    | 语言码数组（见 4.5），缺省 `["zh-CN"]`                                    | 卡片语言徽标与语言筛选依据，须与包内 manifest 完全一致                |
| `thumbnailUrl` | 绝对 http(s) 地址，或相对清单地址的路径（可选）                           | 卡片缩略图；缺省或无效时按未声明处理，显示内置默认封面                |
| `downloadUrl`  | 合法 URL；线上（https）清单必须为 `https`，明文 `http` 仅本地调试清单放行 | 案例 zip 压缩包地址，与清单同源托管（官方归档为同一 release 的附件）  |
| `sha256`       | 64 位小写十六进制                                                         | 压缩包字节流的 SHA-256 摘要，下载后流式校验，防止镜像或网络层替换内容 |

`title`、`description`、`category`、`languages` 是包内 manifest 对应字段的冗余镜像，使列表页无需逐案例下载即可完整渲染；预览、输入要求等其余细节在安装后从包内 manifest 获得。镜像漂移会造成「列表显示的」与「实际安装的」不一致：`id`、`version`、`languages` 在安装时逐项校验，任一不符拒绝安装（见 4.4）；其余镜像字段安装后以包内 manifest 为准展示。

`thumbnailUrl` 是选填的卡片缩略图地址，可以是绝对 http(s) URL，也可以是相对清单地址的路径。缺省、无法解析或非 http(s) 的值一律按未声明处理，卡片显示内置默认封面，缩略图加载失败不影响清单可用。缩略图由主进程在加载清单时抓取（并发 3、单张超时 8 秒、体积上限 512 KB，仅接受 png、jpeg、webp、gif），结果同时做内存缓存和 24 小时磁盘缓存（过期后重新下载，下载失败沿用旧图），再以 data URL 形式附在返回渲染层的卡片 `thumbnail` 字段上。`thumbnail` 不属于清单文件，渲染层把条目传回主进程发起下载时该字段会被丢弃。

官方归档清单样例（7 条中节选 2 条；`landing-page` 与 4.2 的 manifest 样例为同一案例，可对照镜像字段）：

```json
{
    "schemaVersion": 1,
    "cases": [
        {
            "id": "landing-page",
            "version": 1,
            "title": {
                "zh-CN": "把一个想法变成落地页",
                "en-US": "Give your next idea a landing page"
            },
            "description": {
                "zh-CN": "套用一份完整网页模板，替换品牌和文案，快速做出可以打开的活动页面。",
                "en-US": "Start with a complete webpage template and replace the brand and copy to create a working campaign page."
            },
            "category": "website",
            "languages": ["en-US"],
            "downloadUrl": "https://gitcode.com/openharmony-robot/OpenDesk/releases/download/inspiration/landing-page-v1.zip",
            "sha256": "c3de4d17d76222bb21037d7c44ebbfb8b0c73c6570e4239d41bb2e5428e13627"
        },
        {
            "id": "weekly-insight",
            "version": 1,
            "title": {
                "zh-CN": "让数据变成下一步行动",
                "en-US": "Turn your data into a next step"
            },
            "description": {
                "zh-CN": "把一份 CSV 变成清晰的经营周报，发现增长来源、风险和下一步行动。",
                "en-US": "Turn a CSV into a clear weekly business report with growth drivers, risks, and next steps."
            },
            "category": "analysis",
            "languages": ["zh-CN"],
            "downloadUrl": "https://gitcode.com/openharmony-robot/OpenDesk/releases/download/inspiration/weekly-insight-v1.zip",
            "sha256": "ebfa561c2aef2d3435b8783062d265a14dbed397b87af601aa1a4d0673d5e362"
        }
    ]
}
```

### 4.4 案例压缩包与安装

清单条目通过 `downloadUrl` 指向一个 zip 压缩包，包内容即 3 中描述的案例目录。官方归档的命名惯例是 `{id}-v{version}.zip`，一个条目对应一个附件。压缩包内部兼容两种形态：

```text
形态一：根目录平铺（官方归档采用）      形态二：单层目录包裹
landing-page-v1.zip                     landing-page-v1.zip
├── manifest.json                       └── landing-page/
└── assets/                                 ├── manifest.json
    ├── index.html                          └── assets/
    └── brand-brief.md                          └── ...
```

安装器先在解压根目录找 `manifest.json`；找不到时若根下只有一个子目录，则下钻该目录继续找——只下钻一层，不支持更深嵌套。两种形态安装后的落位一致：`{社区缓存根}/cases/{caseId}/`，其中 `caseId` 取校验通过的包内 manifest `id`，不是 zip 文件名。

安装流程的安全约束：

1. 下载先落临时目录，流式计算 SHA-256 与清单条目的 `sha256` 比对，校验通过才进入解压。
2. 解压同样在临时目录进行，逐条目检查路径必须落在解压根内（zip-slip 防护），并跳过 `__MACOSX/` 条目。
3. 解析包内 `manifest.json`，校验 `id`、`version`、`languages` 与清单条目完全一致，任一不符即拒绝，坏包不污染已安装案例。
4. 校验全部通过后整体换位到 `cases/{caseId}`；更新覆盖时先把旧目录挪到临时备份，换位失败原样还回。
5. 安装成功后写入 `channel.json` 记录来源渠道（见 5.1），在 `usage.json` 记录下载时间戳 `downloadedAt`（见 5），最后清理临时目录。

作者打包只需包含 `manifest.json` 与 manifest 声明的资源文件；不要包含 `channel.json`（安装时生成）或 manifest 未声明的文件。

`inspiration:downloadCase` 在同步预检通过后立即返回 `{ caseId }`，下载、校验与安装都在后台进行，进度与结果只通过 `inspiration:downloadsChanged` 推送（见 5）。安装完成后主进程使合并目录缓存失效、同步预览协议登记，并停止该案例上仍在运行的预览进程。

### 4.5 案例支持语言

案例通过 `languages` 字段声明其内容本身可用的语言。该字段是交集式声明，某语言必须同时满足以下条件才能列出：

- 默认提示词 `recipe.prompt` 已提供该语言的版本；
- 预期任务产物以该语言产出（由提示词与案例说明引导）；
- 案例素材资源支持该语言，包括预览文件、模板文件和样例输入。素材没有某语言的平替时该维度即不支持该语言，例如图片素材均为中文且无其他语种版本，素材维度就只有中文。

任一维度不支持的语言不得写入 `languages`。`languages` 与 4.1 的本地化文案相互独立：本地化文案决定界面文案如何翻译展示，`languages` 描述案例内容实际可用的语言，界面文案的完备程度不能扩大 `languages` 的声明范围。

字段约束：

- 字符串数组，每项为开放语言码，不设封闭枚举。语言码统一为「主码 + 子标签」完整形式：2–3 位小写字母主码、连字符、1–8 位字母数字子标签，如 `zh-CN`、`en-US`、`pt-BR`，与界面语言风格一致；不使用无子标签的简式（如 `en`），避免 `en` 与 `en-US` 在筛选中被视为不同语言。`zh-CN` 与 `zh-TW` 视为不同语言。schema 正则为 `^[a-z]{2,3}-[A-Za-z0-9]{1,8}$`。
- 至少 1 项、至多 10 项，不允许重复；解析保留声明顺序。
- 不在已知范围内的语言码仍为合法值，界面按原样展示，不报错也不静默丢弃。
- 缺省值为 `["zh-CN"]`，未声明时视为仅支持中文；作者可自定义声明一种或多种语言，例如同时支持中英文的案例写 `["zh-CN", "en-US"]`，仅支持中文的案例写 `["zh-CN"]` 或直接省略。存量 manifest 无需迁移；`schemaVersion` 保持 `1`，不因本字段升级。
- 社区清单条目冗余镜像 `languages`，与 `title`、`category` 等字段的快照策略一致，列表页不下载 manifest 即可渲染语言徽标并执行语言筛选；镜像值与包内 manifest 的一致性在安装时校验（见 4.4）。

### 4.6 本地与远程共用规则

无论内容来自内置目录、社区安装还是后续的其他 provider，都先解析 JSON，再通过同一套 schema 得到共享类型，随后才进入详情和执行流程。不得按来源绕过版本、路径或依赖验证。

资源路径是相对于案例目录的路径，不是本机绝对路径。远程来源（如社区渠道）应将完整案例包验证并落入受控缓存，再交给现有资源准备逻辑；不能把远程 URL 直接当作本地文件路径。远程获取的认证、更新策略和来源可信度另行设计，不通过 `author`、`institution` 等署名字段自动授予执行权限。

## 5. 列表与详情

侧栏展开和收起时都通过「应用 → 灵感」进入，不再设置独立的侧栏按钮。新任务页快捷入口位于「为你推荐」内容框底部的独立页脚，上方列表在剩余区域内滚动；窄窗口下文案可换行，入口不随列表内容滚走。其他分类和文件搜索不显示此入口，返回推荐页后恢复。短窗口下推荐面板整体收起时，仍可从「应用」菜单进入灵感。

列表提供分类、文本搜索、语言筛选和收藏筛选。首版收藏以案例 ID 列表保存在 renderer 的 `localStorage`，与案例内容分开保存；收藏操作不能改写打包的 `catalog.json` 或 `manifest.json`。

语言筛选依据案例的 `languages` 声明（见 4.5）。工具栏提供语言下拉框（单选），选项为「全部语言」加当前已加载案例的 `languages` 并集；默认选中「全部语言」，不按语言过滤，用户调整后在本会话内保持。匹配语义为案例须声明所选语言；所选语言不在当前选项中时回落到「全部语言」。卡片以徽标展示支持语言，详情页在作者等元信息中展示语言列表；常见语言码按界面语言显示本地化语言名，未收录的语言码原样展示。筛选在 renderer 内存中完成，主进程不新增语言筛选通道，下载与安装链路也不按语言改写案例内容。

未安装的社区条目进入详情页时自动静默下载并校验安装：详情页内展示下载与安装进度，完成后自动切换为已安装案例的完整详情；条目处于下载中、安装中或已完成状态时不重复触发，失败后再次进入详情页自动重试，同时保留手动重试入口。浏览列表页和打开已安装案例详情不触发任何社区下载。下载与安装的进度和结果只通过 `inspiration:downloadsChanged` 事件回到页面，下载完成不弹系统通知。

社区安装的案例在社区数据目录的 `usage.json` 中记录三个使用时间戳：`downloadedAt`（下载安装成功）、`openedAt`（打开案例详情，经 `inspiration:markCaseViewed` 上报）、`reproducedAt`（用案例成功准备出任务草稿）。内置案例不记录；卸载案例时一并清除对应记录。

详情包含成果预览、作者与机构署名、输入要求、预期输出、技能依赖和可编辑的任务说明。预览来自案例的 `previewEntries`，详情页的预览页签与条目一一对应，默认展示第一项；切换预览和运行预览都不创建任务、不调用模型。

`file` 条目预览案例包内的文件，支持以下形态：

- `.html` 文件一律按运行态网页预览：主进程经自定义协议 `inspiration-preview` 把案例目录映射为可按相对路径加载的资源，页面用 `<webview>` 内嵌展示，脚本可以执行（如游戏类 HTML）。预览使用独立的持久化 partition（`persist:opendesk-inspiration-preview`）隔离站点数据，关闭 `nodeIntegration`、开启 `contextIsolation`，不开放 `allowpopups`；预览文档不接入 Electron/Node 能力。
- Markdown 按富文本渲染，纯文本直接展示。不能把源内容作为未经清理的 HTML 注入宿主页面。案例文件名和错误内容同样按文本渲染。
- CSV 与 XLSX 共用 GenOffice Sheets 只读控件。由于嵌入入口只接受 XLSX，主进程使用 GenOffice 的 CSV 导入器生成临时工作簿，原始 CSV 保持不变。临时文件按内容复用，退出应用时清理。预览最多解析前 100 万个字符，保留首行和后续 500 行、前 64 列，截断时显示提示。导入保留前导零和日期文本，公式形式的字段按文本处理。
- 图片由主窗口中的 `<img>` 通过 `inspiration-preview` 协议加载。默认 session 的协议处理器在 Electron 就绪后、主窗口首次导航前注册。图片加载或解码失败时显示错误提示，用户可以重试。切换页签后忽略旧图片的错误事件。
- PPTX、XLSX、DOCX 和 PDF 由内置 Office 控件预览。主进程核对案例声明、文件实际位置、格式和 64 MiB 大小上限。渲染层只在 Office 专用分区加载客户端自带的控件页面，使用 `mode=preview`。预览不绑定编辑任务，主进程拒绝预览会话提交文档。PDF 使用 Office 自带的 PDF.js 查看器。

`web` 条目把本地网页服务内嵌到详情页。进入该预览时渲染层调用 `inspiration:startWebPreview`，主进程在 `127.0.0.1` 上选一个空闲端口启动 `interpreter` 与 `args` 指定的服务：环境变量注入 `HOST`、`PORT`，并替换 `args` 和 `previewUrl` 中的 `${HOST}`、`${PORT}`；服务就绪后按 `previewUrl` 以同样的 `<webview>` 展示。展示期间渲染层每 15 秒发送一次 `inspiration:heartbeatWebPreview`，主进程每 30 秒巡检，连续 5 分钟收不到心跳即回收该预览进程；切走预览页签时渲染层停止心跳。同一案例的同一条目复用仍在运行的服务。

`command` 条目不会自动执行：详情页只显示「打开 {title}」按钮，用户点击后才通过 `inspiration:runPreviewCommand` 运行这条一次性命令。启动失败的原因（解释器缺失、命令启动失败）显示在状态条，不打断浏览。`command` 条目与 `web` 条目同口径：执行前同样分配端口，`args` 中的 `${HOST}`、`${PORT}` 替换为实际值，并以 `HOST`、`PORT` 环境变量注入。

预览条目的 `type` 是开放联合。当前版本只认识 `file`、`web`、`command`；新版本清单带来的其他类型在运行态归一为「暂不支持」，详情页保留该页签并提示升级 OpenDesk，不发起预览请求，也不影响案例其余内容。发布前的校验脚本按当前版本支持的类型检查，未知类型视为错误，避免作者笔误被静默放过。

解释器解析：`node` 在 PATH 上找不到时回退到 Electron 自带的 Node（以 `ELECTRON_RUN_AS_NODE=1` 运行）；`python` 依次尝试 `python`、`python3`，都找不到时返回 `interpreterNotFound`，不回退。

首版网页模板应自包含，预览不依赖外部网络资源。详情预览只读取 `previewEntries` 中声明的案例资产，运行态预览的资源由主进程做路径检查后经自定义协议提供。预期产物列表（`outputs`）在详情页仅以路径文本展示，不提供预览入口；套版案例的产物使用运行目录路径（`template/` 前缀）。

按文本读取的预览单文件上限与套版输入的单文件限制一致（64 MB），超过上限（`fileTooLarge`）的资产给出明确的超限提示，不提供注定失败的重试入口。`file` 条目可通过预览标题旁的外部打开入口交给系统默认程序（浏览器）完整展示：主进程解析预览文件对应的案例文件绝对路径（同样受声明的资源路径约束），复用平台 `openPath` 能力打开；未注入打开能力的环境下返回 `openUnavailable` 并提示重试。`web` 与 `command` 条目没有对应的案例文件，不显示该入口。

### 5.1 灵感社区来源（渠道）

社区案例目录支持多个来源（渠道）。一个来源就是一份托管在 http(s) 地址上的清单 `catalog.json`，配置存储于 `applications.inspiration.channels`：

- 官方来源固定为 GitCode 归档 release 的清单地址（`INSPIRATION_COMMUNITY_CATALOG_URL`），始终排在首位，只能启用或禁用，不能改名、改地址或删除；地址以代码常量为准，配置中残留的旧地址不生效。
- 自定义来源由用户在「设置 → 仓库设置」页签（`inspiration-channel-settings`，与测评集/插件仓库同页签）添加，填写名称与清单地址。添加或编辑时主进程联网验证清单可解析且含至少一个案例，验证通过才落配置；名称与地址去重，自定义来源上限 20 个。
- 来源增删、启停与改名立即生效，无需重启：灵感页通过 `channelsChanged` 事件感知配置变化并刷新页签与清单。

灵感页只要有启用来源（含单个官方来源）就于目录标题下方显示来源页签；全部来源被禁用时页签栏仅剩「已安装」页签并默认停留其上（已禁用来源的清单不再叠加，与该页签的纯库视图语义一致）；无渠道桥的旧渲染环境（渠道列表为空）没有页签可渲染，页面退回完整库视图：全量展示已安装案例并叠加官方社区清单。页签悬停提示来源地址，选择在本会话内跨页面重建保持。切换页签按该来源的地址与独立缓存重新加载清单；当前来源被删除或禁用时回落到第一个启用来源（全部禁用时回落「已安装」页签）并重载。请求不存在或已禁用的来源返回明确错误（`invalidRequest`），不得回退到其他来源的清单——渲染层可能仍握着旧页签，静默回落会让用户在错误的目录里浏览。自定义来源的清单缓存按「来源 id + 地址哈希」派生文件名互相隔离，删除来源时同步清理其缓存文件。

来源页签末尾固定一个「已安装」页签（与插件市场的已安装页签同先例）：全局库视图，展示内置案例与所有渠道已安装的社区案例，不按归属过滤、不叠加社区清单未安装条目（因此没有下载入口），页签带已装计数徽标。该页签选择同样在本会话内保持；来源增删/启停不会使其回落（页签哨兵 id `installed` 始终有效，渠道列表非空时页签栏始终显示——全部来源被禁用时导航仅剩该页签）。默认进入灵感页仍落在第一个启用来源，而不是「已安装」；全部来源被禁用时没有可落来源，默认停留「已安装」。

已安装案例按安装来源渠道隔离展示：下载安装时在案例目录写入 `channel.json` 记录来源渠道 id，渠道页签只显示从该渠道安装的案例（叠加该渠道清单中未安装的条目），跨渠道安装的案例在其他页签不可见。渠道 id 记录只服务于展示过滤，不参与下载校验：灵感页可能握着刚被删除来源的旧卡片，下载仍按清单条目执行。历史案例（无渠道记录或记录损坏）按官方来源兜底展示；来源渠道已被删除或禁用（页签不可达）的案例不做渠道兜底——渠道页签严格按归属隔离，悬空归属案例只保留在「已安装」页签，不会彻底失去查看入口；同一案例被更高版本替换时，渠道归属跟随最新一次下载的来源。

### 5.2 版本更新与卸载

社区条目相对本地安装版本有三种状态（`resolveInspirationInstallState` 纯函数，渲染层卡片判定与主进程下载闸门共用同一口径，避免界面显示能装、装下去却被拒）：

- `not-installed`：本地没装。社区卡片提供「下载」入口，进入详情页自动静默下载（见 5）。
- `installed`：已安装且清单不比本地新，含本地 manifest 损坏读不出版本的情况（无从比较，不打扰用户）。已装条目在目录中按已安装案例展示，不提供重复下载入口。
- `update-available`：清单版本高于本地版本。社区条目与已装卡片在目录中并列展示（更新入口），详情页显示本地当前版本而非清单版本，提供「更新」按钮由用户手动触发升级——不自动替换已安装的案例。

主进程 `downloadCase` 是版本闸门的最终防线（`resolveInspirationDownloadBlock`）：同版本重装拒绝（`alreadyInstalled`），清单更旧拒绝（`versionNotNewer`，防止其他渠道的旧条目把本地新版覆盖回去、连渠道归属一起劫走）；本地目录在但 manifest 损坏时放行，作为修复路径（替换整目录后案例恢复可用）；仅清单更新时放行覆盖安装，沿用下载校验与备份还原流程。入口层（electron.ts 处理器）做同口径同步预检，把注定失败的操作在调用 store 之前就拒绝，省一次无谓的下载状态推送；store 是真正的拦截层，直接调用方与渲染层请求遵循同一套规则。版本号是 schema 约束的正整数，直接比较，不引入 SemVer。

社区安装的案例（详情数据带安装来源渠道标记 `installedChannelId`）在已安装详情页提供「卸载案例」入口，内置案例不提供卸载：

- 卸载是危险操作，先经确认弹窗二次确认；删除被拒（下载进行中、已在他处卸载等）时详情页状态提示条给出本地化原因，不打断浏览。
- 主进程 `inspiration:deleteCase` 处理器对 caseId 做白名单校验（与案例 id schema 约定同源的字符集，路径分隔符、盘符与相对段一律不合法，越界请求在入口即拒绝），再做同步预检：下载/安装中拒绝（`downloadInProgress`），未安装拒绝（`notInstalled`）。
- store 层 `deleteCase` 以 `isInside` 检查解析结果必须落在社区案例目录内——这是防路径逃逸的真正闸门；随后 `rmSync` 递归移除案例目录，清空该案例的下载状态并推送 `downloadsChanged`，使社区卡片立即回到「下载」形态而非残留「已安装」。
- 删除成功后主进程使合并目录缓存失效并同步预览协议登记，案例列表与预览立即不可见该案例；删除后可随时重新下载安装，互斥与版本闸门都不拦截重装。

## 6. 准备任务与网页套版

三种入口都准备可编辑草稿，浏览案例或准备草稿不会自动发送模型请求。用户可以检查提示词和附件，再使用现有输入框提交。

| 入口       | 目标                                                 |
| ---------- | ---------------------------------------------------- |
| 做同款     | 创建在本机运行、使用主 Agent 的普通任务并填入草稿    |
| 发送到对话 | 替换首页未发送的文字、文件和图片，提交时创建本机任务 |
| 发送到任务 | 选择待机中的现有本机主 Agent 任务并填入草稿          |

准备流程：

「发送到对话」仅替换输入框的未发送草稿，不删除聊天历史；准备或写入失败保留原草稿。同一次成功投递的请求重试时不再次替换，保留用户后续编辑。「发送到任务」仍追加到所选任务的草稿。

1. 按案例 ID 从已验证目录获取 manifest，检查协议版本和文件资源。
2. 以 `{ bundleName, name }` 精确检查技能依赖；缺失、禁用或当前 Agent 无法访问时统一返回 `skillUnavailable`，不按同名技能任意替代，也不自动安装远程技能。
3. 将案例提供的样例输入或用户选择的本地文件复制到受控运行目录。案例默认使用自带样例完成试用；详情页可以选择自己的文件，并在准备前检查必需输入。文本输入按输入标签加入任务上下文。
4. 套版案例复制明确列出的模板文件并保持相对目录关系。
5. 生成提示词、文件路径和案例来源信息，按所选入口创建任务或填入目标输入框的草稿。
6. 用户检查并提交草稿，沿用现有任务执行、权限和模型选择逻辑。
7. 任务生成实际成果后，使用现有任务产物和 HTML 浏览器预览入口查看。

「做同款」使用准备时用户设置的有效工作空间创建任务，案例资料和产物按请求隔离，避免覆盖工作空间内的同名文件：

```text
{getEffectiveWorkspace()}/inspiration/{requestId}/
├── inspiration.json
├── inputs/
└── template/
```

「发送到对话／任务」仍使用 `{getOpendeskDirectory()}/inspiration/runs/{requestId}/` 保存准备资料，通过绝对路径引用副本。

`inspiration.json` 保存案例 ID、版本等来源信息，便于定位使用了哪一版配方。草稿的 `workspace` 是案例运行目录，`taskWorkspace` 是「做同款」实际绑定的工作空间；提示词明确区分任务工作区和本次产物目录。修改全局工作空间只影响之后的新请求，不迁移已有任务。不同请求在同一工作空间中创建独立任务，同一请求通过准备记录重试，不按工作空间复用其他任务。草稿沿用现有输入组件的文件规则：CSV 等支持的格式作为附件，提交时通过 `attachFiles` 授予具体文件读取权限；Markdown、HTML 等格式作为提示词中的文件路径引用，读取和写入仍按任务原有权限处理。提示词已包含的路径不重复追加。

附件授权只覆盖具体文件的读取，不能据此认为整个模板目录都已授权。写入副本或访问其他资源仍遵循既有任务权限和审批流程。首版网页采用单个自包含 HTML 文件，以减少跨文件依赖。

因为运行目录和输入副本位于本机，首页灵感草稿也使用本机执行，并向用户显示这一约束。提交时用单次任务的 `localOnly` 选项覆盖远程节点选择，不修改全局默认节点。通过持久化的准备目录与当前 Prompt／附件引用识别灵感草稿，切走再回首页仍保留约束；用户完全替换为无关内容后，不再限制该草稿的执行节点。

网页套版必须复制真实源文件，不仅把预览截图和 Prompt 发送给模型。模型读取运行目录中的副本并修改，不能覆写案例源文件。复制后的资源引用应仍可解析；生成结果不能覆盖其他任务或用户原有文件。

网页套版案例在模板入口 HTML 副本上原位修改，预期输出和自动预览使用同一路径。任务从 `running` 转为正常的 `stopped` 状态后打开当前 HTML；`waiting` 是初始或等待状态，不表示已经完成。若任务在后台，则等用户切回后再打开，不能抢占当前页面。预览状态保存在本地，renderer 重启后可以恢复；首页提交通过新建任务事件中的附件路径或实际提交的文本引用关联模板，不依赖发送后已清空的输入框。自动打开文件不代表模型成果已经通过质量验证，手动停止的任务也可能只有部分修改。

## 7. 校验与错误恢复

### 7.1 路径边界

- manifest 路径限制在目录根内；预览、样例和模板路径限制在对应案例目录内。
- 拒绝绝对路径、盘符、UNC 路径、`..` 越界及不符合约定的路径分隔方式。
- 检查规范化路径和真实路径，防止符号链接或目录联接将读取范围引向案例目录之外。
- 模板资源必须存在且为普通文件；缺失或目录项不能默默跳过。
- `web` 条目的 `previewUrl` 必须是 http 回环地址（`127.0.0.1`、`localhost` 或 `[::1]`），端口由主进程分配，不能指向其他主机；预览进程固定在案例目录内启动，参数按引号切分后直接执行，不经过 shell。
- 复制目标必须位于本次操作的受控运行目录，不能信任 renderer 提交的任意目标路径。

### 7.2 操作状态

界面应区分加载、可操作、准备中、准备失败等状态。准备期间禁用重复触发入口，避免同一次操作连续创建多个任务；后续成功完成后，用户可以主动再次创建独立任务。同一请求 ID 的失败重试复用已准备的运行目录和任务，renderer 也按请求 ID 与目标输入框记录投递，防止重试时重复追加 Prompt。

资源缺失、无效 JSON、协议不兼容、依赖不可用、复制失败或任务草稿创建失败时，应保留当前案例和用户输入，显示可理解的本地化原因，并允许用户修正后重试。主进程日志可以保留技术详情，界面不能直接展示未经翻译的内部异常字符串。

操作成功前不能清空现有草稿或把附件挂到不相关任务。失败后产生的临时文件不能被作为完整案例继续执行；后续重试只能复用已确认完整的准备结果。

填入任务草稿前必须等待输入组件绑定目标任务，并完成原有草稿恢复。新内容追加到现有草稿，不能覆盖用户已输入的文本。若导航后填入失败，恢复原灵感详情组件及编辑内容，显示本地化错误并允许重试。`localStorage` 不可用时，当前会话的草稿投递仍应可用，但不能承诺重启后的状态恢复。

## 8. 测试与验收

按测试先行方式建立以下测试，再实现对应业务。Jest 测试放在 `src/tests/ut/**/*.test.ts`；使用 `node:test` 的文件放在 `src/tests/ut/node/**/*.test.{js,ts}`，源码相对导入保留 `.js` 后缀。

| 场景         | 验收要点                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JSON 契约    | 案例通过共享 schema；无效版本、重复 ID、索引版本不一致和非法字段（含已移除的 `recipe.agentRef`）失败                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 资源校验     | 缺文件、绝对路径、父目录越界、符号链接越界和非法模板入口被拒绝                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 目录与状态   | 分类、搜索、收藏正确；刷新后收藏可恢复且不修改案例内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 支持语言     | `languages` 缺省为 `["zh-CN"]`；空数组、重复项、超限和非法语言码校验失败；未知语言码原样展示；清单条目镜像与 manifest 一致                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 语言筛选     | 单选精确匹配正确，默认选中「全部语言」不过滤；所选语言缺失时回落到「全部语言」；语言名、徽标和筛选控件均有中英文案                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 社区下载     | 进入未安装社区条目详情页即静默下载安装并自动切换完整详情；下载/安装/完成状态不重复触发；失败自动与手动重试可用；列表与已安装详情不触发下载；进度只经 `inspiration:downloadsChanged` 推送，下载完成不弹系统通知                                                                                                                                                                                                                                                                                                                                 |
| 社区来源     | 官方来源固定地址仅可启停；自定义来源添加/编辑联网验证、名称与地址去重并限量；灵感页有启用来源（含单个官方）即显示页签，全部禁用时仅剩「已安装」页签并默认停留（不叠加禁用来源清单），无渠道桥旧环境退回完整库视图，切换按来源加载独立缓存清单；被禁/被删来源显式报错并回落；删除来源清理其缓存；页签末尾固定「已安装」页签（全局库视图：所有渠道已装案例 + 内置案例，带已装计数，选择会话保持且不随来源增删回落）；已安装案例按安装来源渠道隔离展示（历史案例按官方兜底；悬空归属——来源已删/禁——只保留在「已安装」页签；版本替换跟随最新下载） |
| 版本更新     | 三态判定渲染层与主进程共用同一口径：未安装显示下载、已安装（含 manifest 损坏）不重复提供入口、可更新并列展示并提供手动「更新」按钮（详情页显示本地版本，不自动替换）；主进程闸门拒绝同版重装（`alreadyInstalled`）与降级（`versionNotNewer`），manifest 损坏时放行修复；入口预检与 store 拦截同一套规则，直接调用方同口径                                                                                                                                                                                                                      |
| 案例卸载     | 已安装详情页对社区安装案例提供卸载入口（内置案例不提供），确认弹窗后删除；caseId 白名单拒绝路径分隔符/盘符/相对段，store 以 `isInside` 做真正闸门；下载中（`downloadInProgress`）与未安装（`notInstalled`）拒绝；删除移除案例目录、清空下载状态并推送，合并目录缓存失效后卡片回到「下载」形态；删除后可重新下载安装，互斥与版本闸门不拦截                                                                                                                                                                                                      |
| 预览渲染     | `.html` file 条目以运行态 `<webview>` 内嵌展示且脚本可执行，webview 关闭 `nodeIntegration`、不开放 `allowpopups`；Markdown 按富文本渲染（原始 HTML 一律按文字显示、图片不加载、链接仅放行 http(s) 并交给系统浏览器，整篇超过 100 万字符或单行超过 2 万字符时退回纯文本），图片内嵌显示，PPTX、XLSX、DOCX、PDF 通过 Office 只读预览，切换页签销毁旧控件，CSV 通过只读 Sheets 展示，纯文本与 CSV 不注入宿主；切换预览不启动模型请求                                                                                                              |
| 预览进程     | `web` 条目经 `inspiration:startWebPreview` 在 `127.0.0.1` 空闲端口启动并注入 `HOST`/`PORT`，心跳停止 5 分钟后回收；`command` 条目仅在点击「打开 {title}」后执行（同样分配端口并注入 `HOST`/`PORT`）；`node` 缺失回退 Electron 内置 Node，`python` 缺失报 `interpreterNotFound`                                                                                                                                                                                                                                                                 |
| 产物预览     | 预览只读取 `previewEntries` 声明的资源，越界或未声明路径拒绝；`outputs` 仅以路径文本展示；超大文本预览给出超限提示且无重试入口（图片与 Office 文件超限同样拒绝内嵌）                                                                                                                                                                                                                                                                                                                                                                           |
| 外部打开     | 预览标题与超限提示中的外部打开入口把当前 `file` 条目对应的案例文件交给平台 `openPath`；未声明路径拒绝，未注入打开能力返回 `openUnavailable`，失败显示本地化提示；`web`、`command` 条目不显示该入口                                                                                                                                                                                                                                                                                                                                             |
| 草稿准备     | Prompt、参考文件、案例来源正确关联到所选的新任务、首页或待机任务；用户提交前不执行                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 技能依赖     | 按 bundle 和名称匹配，缺失或不可用时提供可恢复错误                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 网页套版     | 复制真实 HTML 及声明资源，相对引用有效，源文件保持不变                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 重复与失败   | 准备中重复点击不创建重复任务；失败保留输入并能重试                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 预览生命周期 | `running → stopped` 后预览；后台不抢焦点；切回和重启后恢复；失败和再次运行不提前预览                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 本地化       | 中英文按钮、状态、输入标签、依赖提示和错误提示均有对应文案；本地化文案映射按「精确语言 → 同主语言 → `en-US` → 首个有文案的语言」回落                                                                                                                                                                                                                                                                                                                                                                                                           |
| 社区缩略图   | `thumbnailUrl` 缺省或损坏时显示内置默认封面；抓取受并发、超时与体积限制，结果做内存与磁盘缓存，清单加载不因缩略图失败中断                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 使用记录     | 社区安装案例记录 `downloadedAt`、`openedAt`、`reproducedAt`，内置案例不记录，卸载时清除                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

完成实现后运行：

```bash
npm test
npm run build-cli
npm run build
```

如使用 Node runner，运行相关 `npm run test:node` 测试。人工验收应从侧栏进入灵感页，配置社区目录源并安装案例后试用；其中网页套版案例至少验证预览、复制、编辑草稿、生成和打开成果的完整路径。社区来源应在「设置 → 仓库设置」添加一个测试来源验证：灵感页出现来源页签、切换页签加载对应清单、禁用或删除来源后页签与列表回落正确；从测试来源安装的案例只出现在该来源页签，官方页签不显示它，历史已安装案例归官方页签。若模型未配置，只能确认到草稿准备，不应把模型生成标记为已验证。
