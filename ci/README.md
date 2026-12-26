# OpenDesk CI —— Jenkins + GitCode PR 自动构建

本目录包含 OpenDesk 项目的 CI 流水线配置和辅助脚本。当开发者向 GitCode 仓库提交 Pull Request 时，Jenkins 自动触发构建和测试，并将结果回报到 PR 页面。

## 目录结构

```
Jenkinsfile                  # 流水线定义（项目根目录）
ci/
├── README.md                # 本文件
└── scripts/
    └── gitcode-notify.sh    # GitCode API 回报脚本
```

## 流程概览

```
开发者提交/更新 PR，或在 PR 下评论 test ci
       │
       ▼
GitCode Webhook ──POST──▶ Jenkins (Generic Webhook Trigger)
       │
       ▼
Jenkins Pipeline:
  1. Checkout  → 校验 PR 参数、更新 Git 缓存、检出 main
  2. Prepare   → 检查环境、发送启动评论
  3. Build     → 核对源提交 SHA、合并 PR、安装依赖、编译并归档 CLI
  4. Test      → 文档检查、内置插件 ZIP 测试、LanceDB 存储测试、单元测试
  5. Report    → 向 PR 回传构建结果及日志摘要
  6. Cleanup   → 删除本次构建的独立工作区
```

新建 PR、更新源分支代码或修改 PR 的目标分支时触发构建。仅修改标签、标题、描述或因其他 PR 合入导致目标分支前进时，不会自动重跑。

如需重新验证，在 PR 下单独评论 `test ci`，忽略大小写和首尾空白。系统评论和其他评论不会触发构建。

## Jenkins 侧配置

### 前置条件

- Jenkins 版本 >= 2.387
- 已安装以下插件：
    - **Generic Webhook Trigger Plugin** — 接收 GitCode Webhook
    - **Pipeline** — Pipeline 执行引擎（通常已预装）
    - **Git**、**Credentials Binding** 和 **Timestamper** — 检出代码、绑定凭据和记录时间戳

### 步骤 1：配置 Node.js

确保 Jenkins 节点上的 Node.js 版本满足 [package.json](../package.json) 的 `engines` 要求，并将 [Jenkinsfile](../Jenkinsfile) 中的 `NODEJS_HOME` 指向实际安装目录。

### 步骤 2：创建 Credentials

1. 进入 **Manage Jenkins → Credentials → (global)**
2. 点击 **Add Credentials**
3. 类型选择 **Secret text**
4. 分别创建以下两个 ID 的凭据：
    - `gitcode-api-token` 用于拉取目标分支和 PR 源分支
    - `gitcode-ci-bot-token` 用于发布启动、结果和检出失败评论
5. 在 **Secret** 中填写对应的 GitCode Personal Access Token
6. 保存

### 步骤 3：创建 Pipeline 项目

1. **New Item → Pipeline**，命名为 `OpenDesk-PR-CI`。勾选 **Do not allow concurrent builds**，关闭 **Abort previous builds**，让后续构建排队等待。
2. 配置 **Build Triggers**：
    - 勾选 **Generic Webhook Trigger**
    - 为 Webhook 单独设置触发令牌
    - 添加以下 **Post content parameters**，类型选 JSONPath，默认值和单个变量的过滤表达式留空。

        普通 PR 事件从 `object_attributes` 获取分支和提交信息。

        | 变量名               | JSONPath 表达式                           | 说明                           |
        | -------------------- | ----------------------------------------- | ------------------------------ |
        | `PR_NUMBER`          | `$.object_attributes.iid`                 | PR 编号                        |
        | `PR_SOURCE_BRANCH`   | `$.object_attributes.source_branch`       | 源分支                         |
        | `PR_TARGET_BRANCH`   | `$.object_attributes.target_branch`       | 目标分支                       |
        | `PR_COMMIT_SHA`      | `$.object_attributes.last_commit.id`      | 最新 commit SHA                |
        | `PR_REPO_URL`        | `$.project.git_http_url`                  | 目标仓库 clone 地址            |
        | `PR_SOURCE_REPO_URL` | `$.object_attributes.source.git_http_url` | 源仓库 clone 地址（fork 场景） |
        | `PR_ACTION`          | `$.object_attributes.action`              | 操作类型（用于过滤）           |

        再添加触发过滤和评论事件所需的变量。评论事件的 `object_attributes` 描述评论本身。`EVENT_KIND=note` 时，Jenkinsfile 用 `merge_request` 中的五个 `NOTE_PR_*` 字段覆盖本次构建对应的 `PR_*` 变量。

        | 变量名                    | JSONPath 表达式                       | 说明                                  |
        | ------------------------- | ------------------------------------- | ------------------------------------- |
        | `EVENT_KIND`              | `$.object_kind`                       | 事件类型（`merge_request` 或 `note`） |
        | `PR_ACT_DESC`             | `$.object_attributes.act_desc`        | 识别源分支更新                        |
        | `PR_TARGET_CHANGED`       | `$.changes.target_branch.current`     | 修改后的目标分支                      |
        | `COMMENT`                 | `$.object_attributes.note`            | 评论正文                              |
        | `NOTEABLE_TYPE`           | `$.object_attributes.noteable_type`   | 评论对象类型                          |
        | `SYSTEM_COMMENT`          | `$.object_attributes.system`          | 是否为系统评论                        |
        | `NOTE_PR_NUMBER`          | `$.merge_request.iid`                 | PR 编号                               |
        | `NOTE_PR_SOURCE_BRANCH`   | `$.merge_request.source_branch`       | 源分支                                |
        | `NOTE_PR_TARGET_BRANCH`   | `$.merge_request.target_branch`       | 目标分支                              |
        | `NOTE_PR_COMMIT_SHA`      | `$.merge_request.last_commit.id`      | 源提交 SHA                            |
        | `NOTE_PR_SOURCE_REPO_URL` | `$.merge_request.source.git_http_url` | 源仓库地址                            |

    - 在 **Optional filter** 中填写以下两项，保持字段顺序和分隔符一致。

        **Text**

        ```text
        $EVENT_KIND|$PR_ACTION|$PR_ACT_DESC|$PR_TARGET_CHANGED|$NOTEABLE_TYPE|$SYSTEM_COMMENT|$COMMENT
        ```

        **Expression**

        ```text
        ^(?:merge_request\|(?:open\|[^|]*\|[^|]*|update\|(?:source_branch_changed\|[^|]*|[^|]*\|[^|]+))\|\|\||note\|\|[^|]*\|[^|]*\|MergeRequest\|false\|(?i:\s*test ci\s*))$
        ```

3. 配置 **Pipeline**：
    - Definition: **Pipeline script from SCM**
    - SCM: **Git**
    - Repository URL: 主仓库的公开 HTTPS 地址，URL 中不要包含令牌
    - Credentials: 按需选择检出凭据。独立检出沿用首个 SCM 远端的地址和凭据 ID，主线缓存更新仍需匿名 HTTPS 访问
    - Branch Specifier: `*/main`
    - Script Path: `Jenkinsfile`
4. 保存

## GitCode 侧配置

### 创建 Webhook

1. 进入仓库 **Settings → WebHooks**
2. 点击 **添加 WebHook**
3. 将 `<webhook-token>` 替换为 Jenkins 触发令牌，填写 Webhook URL。
    ```text
    https://<jenkins-host>/generic-webhook-trigger/invoke?token=<webhook-token>
    ```
4. 勾选 **Pull Request**（或 Merge Request）和 **评论**（Note）事件
5. （可选）配置密码/签名用于安全校验
6. 保存

### GitCode Personal Access Token

1. 进入 **个人设置 → 访问令牌**
2. 分别创建满足仓库读取和 PR 评论权限要求的令牌
3. 将令牌保存到 Jenkins 对应的 Secret text 凭据中

## 环境要求

Jenkins 的 Linux 构建节点需预装 GNU coreutils 及以下工具：

| 组件    | 版本要求   | 说明                             |
| ------- | ---------- | -------------------------------- |
| Node.js | >= 22.19.0 | 以项目 `engines.node` 为准       |
| npm     | >= 9       | 随 Node.js 一起安装              |
| Git     | >= 2.31    | 支持 `GIT_CONFIG_COUNT` 临时配置 |
| curl    | 任意       | 用于调用 GitCode API             |
| Bash    | >= 4.0     | 回报脚本运行环境                 |

### 构建与测试命令

Build 阶段执行 `npm install --prefer-offline` 和 `npm run build-cli`，归档 `dist/cli/*`。Test 阶段依次执行 `npm run check:docs`、内置插件 ZIP 测试、LanceDB 存储测试和 `npm run test:unit`。

## 辅助脚本说明

### `ci/scripts/gitcode-notify.sh`

流水线在合并 PR 前从 `main` 读取通知脚本，通过 PR 评论回报进度和结果。检出阶段无法获取脚本时，若仓库信息和 PR 编号有效，Jenkinsfile 会尝试直接发布失败评论。

```bash
# 发布 PR 评论（纯文本/Markdown）
ci/scripts/gitcode-notify.sh comment <markdown_body>

# 发布带构建日志的 PR 评论（自动提取 ci-logs/ 下的日志文件）
ci/scripts/gitcode-notify.sh comment-with-logs <success|failure|aborted>
```

`comment-with-logs` 会自动：

- 根据构建结果生成阶段状态表格（Build / Test）
- 从 `$CI_LOG_DIR` 提取构建和测试日志，失败时附加日志摘录，成功时附加测试摘要（最后 20 行）
- 日志以 `<details>` 折叠块形式展示，避免 PR 评论过长
- 附带 Jenkins 完整日志链接

如果 PR 评论接口返回非 2xx 状态码，脚本会尝试向源提交发布评论。

## Jenkinsfile 关键设计

- **Merge 策略**：拉取源分支后立即核对 Webhook 提供的 `PR_COMMIT_SHA`，不一致时停止构建。使用 `git merge --no-ff` 将已校验的提交合入目标分支的临时副本。
- **源仓库**：接受 `https://gitcode.com/owner/repo` 格式，可带 `.git` 后缀。普通同仓 PR 缺少源仓库地址时使用 `origin`。
- **超时控制**：Checkout 至 Cleanup 共用 30 分钟超时。
- **并发控制**：同一任务的构建共享 `<默认工作区>@main-cache.git`。任务须保持串行，启用并发前需为缓存更新加锁。
- **工作区与缓存**：每次构建创建 `<默认工作区>@build-<构建号>`，确认路径正确且目录为空后再检出。通过 `reference` 复用主线 Git 对象，优先复用 npm 下载缓存，每次独立安装 `node_modules`。维护缓存前先确认没有构建正在使用它。
- **凭据作用域**：仅在 Git 拉取和评论回传时绑定各自的令牌，依赖安装、编译和测试不直接继承令牌。对于不可信的 PR 代码，还需要单独配置执行环境和权限隔离。
- **构建日志回报**：各阶段通过 `tee` 将输出同时写入日志文件和控制台，Report 阶段提取日志摘要附在 PR 评论中。
- **环境清理**：即使构建、测试或回传失败，仍在 `finally` 中调用 `deleteDir()` 删除独立工作区。工作区释放后，仅尝试删除空的 `<构建工作区>@tmp` 目录。

## 故障排除

| 问题             | 可能原因                  | 解决方法                                                              |
| ---------------- | ------------------------- | --------------------------------------------------------------------- |
| Webhook 未触发   | URL 或 Token 不匹配       | 检查 GitCode Webhook 配置和 Jenkins 触发器 Token 是否一致             |
| `test ci` 未触发 | 事件或过滤规则不匹配      | 核对评论事件、`EVENT_KIND` 和 Optional filter                         |
| PR 变量为空      | JSONPath 配置错误         | 按事件类型核对 `PR_*` 或 `NOTE_PR_*`，手动构建缺少 Webhook 参数       |
| 找不到凭据       | Credentials ID 不匹配     | 核对 Jenkins 凭据 ID 与 Jenkinsfile 中的 `credentialsId`              |
| `node` 未找到    | NODEJS_HOME 路径错误      | 修改 Jenkinsfile 中的 `NODEJS_HOME` 为实际安装路径                    |
| 源提交已变化     | 构建排队期间分支有更新    | 确认最新提交后重新评论 `test ci`                                      |
| 主线缓存更新失败 | 访问或写入失败            | 检查匿名 HTTPS 访问、缓存目录权限和串行构建设置                       |
| merge 冲突       | PR 与目标分支存在冲突     | 在本地解决冲突后更新源分支                                            |
| PR 评论发布失败  | Token 权限不足或 API 限流 | 核对评论权限。构建通过但结果评论未确认送达时，流水线标记为 `UNSTABLE` |
| 临时目录保留     | 目录非空或无法删除        | 检查目录内容和占用情况，流水线不会强制删除非空的 `@tmp` 目录          |
