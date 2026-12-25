# GUI 任务导入与批量导出

## 入口与范围

设置 → 任务设置 → 任务数据：

- **导入任务**：先打开原生文件选择框，选择一个 ZIP 任务包或现有任务 JSON 后展示预览；选择工作空间和要导入的任务。取消选文件不显示预览弹窗。
- **从其他智能体迁移**：行标题为「从其他智能体迁移」（`taskTransfer.migrateFromAgents`），右侧当前只有一个按钮「从Codex迁移」（`taskTransfer.migrateFromCodex`），后续新增其他智能体时在右侧并列扩展。
- **批量导出**：搜索、多选任务，保存为一个 ZIP 文件，自动包含关联子任务。
- 现有任务页的单任务 JSON / HTML 导出保持兼容。

## 从 Codex 迁移的界面与调用链

1. 点击「从Codex迁移」立即弹出与设置页其他模态框一致的页内弹窗（`MODAL_CSS`、`od-confirm-modal-card`、图标色带标题栏、右上角关闭按钮、底部按钮栏），不使用 `dialog.showMessageBox` 等系统提示框，也不等 IPC 返回才挂弹窗。
2. 弹窗第一阶段内嵌三个来源选项：扫描本机 Codex、选择会话或记忆文件、选择记忆目录。只有选「选择会话或记忆文件」或「选择记忆目录」时才由主进程打开原生文件/目录选择框（`showOpenDialog`）。取消系统选择框后停留在来源选择页，可换其他来源或直接关闭。
3. 预览返回后在同一弹窗内切换到选择阶段：工作空间选择器、`full` / `compact` / `text` 记录内容下拉框、搜索、全选/取消与条目列表；「重新选择来源」释放当前预览 token 并退回第一阶段。处理中禁用全部控件并拦截 Esc 关闭。
4. 预览与导入通过独立的 `codexMigration:*` IPC 通道（`window.codexMigrationAPI`）：`previewCodexImport(source)`、`discardCodexImport(token)`、`migrateCodexImport(token, selectedIds, workspace, tools)`。所有通道校验主窗口 sender；预览 token 有效期 10 分钟，操作互斥；导入失败保留快照与选择并续期 10 分钟以便直接重试，成功后消费 token；退出应用时释放未消费快照。
5. **迁移与设置解耦**：`utils/migration` 只负责读取来源、解析会话、增量合并/冲突判定、写入任务/记忆/技能数据，不保存 `setting.json`、不依赖 `aikernel` 或 `applications`（含动态导入和类型导入）。aikernel 的任务反序列化、工具结果外置原语、记忆写入锁与 SKILL.md 解析（`Skill.parseMd`）通过 `CodexMigrationPorts` 注入，在 `src/main/services/codex-migration.ts` 组合绑定；技能校验与运行时加载保持一致（缺 `description` 等必填 frontmatter 的 SKILL.md 会被拒绝），技能目录路径与 `skillRegistry.getSkillsDirectory()` 共用 `src/main/utils/skill-directory.ts` 的实现，目录复制走 `copyTree`。
6. **导入完成后保存/生效走设置接口**：前端在 `codexMigrationAPI.migrate` 成功后调用 `window.settingAPI.completeAgentMigration({ skills })`（通道 `setting:completeAgentMigration`），由 `src/main/applications/settings/service.ts` 的 `completeAgentMigration` 统一刷新 `skillmgr`（主进程 `skillRegistry` 与缓存、订阅者事件 `skillsChanged`、Worker `refresh` 以及经 `SkillMgrApplication.notifySkillsChanged` 清理的 AI Skill 缓存）。技能文件已落盘，运行时刷新异常只记日志，不把已成功的导入误报为失败，也不引导用户重复导入；Worker 刷新带 10 秒超时，回执丢失时会记日志后放行，不让前端弹窗卡在处理中。Web 模式下 `window.codexMigrationAPI` 不存在时弹窗在来源页明确提示「仅支持桌面端应用」。

任务包包含序列化任务记录，包括对话、工具记录、目标及用量等已存在于任务 JSON 中的数据。
外部附件、任务产物和工作目录文件不打包；已有内嵌数据保留。界面明确提示这一范围。

## ZIP 格式 v1

```text
manifest.json
tasks/<task_id>.json
```

```json
{
    "format": "opendesk-task-bundle",
    "version": 1,
    "exportedAt": "2026-09-15T09:00:00.000Z",
    "tasks": [
        {
            "id": "task-a",
            "path": "tasks/task-a.json"
        }
    ]
}
```

每个任务文件继续使用 `TaskState.toJSON()` 的现有格式。未知包版本拒绝导入。
名称和父子关系从任务文件读取，清单仅保存任务 ID 与文件路径。

任务数、单条目大小、解压总量和 ZIP 文件大小不设固定产品上限，后台按任务逐条处理。
包内仅允许清单及任务路径；拒绝重复路径、重复任务 ID、符号链接、加密条目及不支持的压缩算法。
逐条读取 ZIP，验证实际解压长度及 CRC。ZIP 截断、解压错误和校验不匹配提示压缩包损坏，与包结构错误、任务数据错误和磁盘读写失败分开。

## 导入语义

1. 主进程保存临时文件快照，逐条校验并收集摘要。renderer 只接收预览信息和随机 token。
2. 预览有效期为 10 分钟；关闭弹窗、预览到期或成功提交时释放快照。提交成功后消费 token，避免重复提交；失败时保留快照和选择并续期 10 分钟，允许直接重试。
3. 文件整体校验通过后展示预览，默认全选。每次导入均创建新副本，不记录来源摘要或判断重复。
4. 每次导入生成新任务 ID，重映射所选任务的父子关系及消息元数据、目标、用量中的任务引用。任务、消息、目标事件和压缩记录的内部时间戳按原先后顺序映射到导入时刻附近（不同时间相差 1 ms），保留数字/ISO 字符串格式，同一时间仍相同；任务更新时间为导入时刻。聊天正文、工具参数/结果及外部文件事实不做字符串替换，耗时、用量保留。
5. 未选择父任务的子任务成为独立任务。文件内任一任务损坏或存在循环父子关系时，整个文件拒绝导入。
6. 导入任务统一保持停止，活动目标暂停。GUI 预览默认当前工作空间，可通过主页同款工作空间选择器改选；所选目录用于本批任务，不修改应用默认工作空间。主进程提交前校验绝对路径且目录存在。清除来源设备绑定与渠道路由；缺失的模型/Agent 使用本机默认配置，不迁移运行期授权。
7. 逐条读取所选任务，写入临时区并只保留列表元数据。等待进行中的后台保存完成后，使用新 ID 独占创建正式任务文件，一次提交索引并发布一次任务列表更新。任一文件或索引写入失败，撤回本批新增任务及文件，保留原有任务。等待后台保存或提交索引时遇到 rename 的 EPERM/EACCES/EBUSY，仅在尚未发布正式文件或回滚完整后异步静默重试同一批 ID，共最多 6 次尝试（重试间隔 50/100/200/400/400 ms）；其他错误或回滚不完整时直接保留诊断并返回失败。
8. 处理中禁用提交按钮，结束后显示导入数量或错误。失败时恢复操作，保留任务选择和工作空间；导入保存失败时仅显示“暂时无法保存导入的任务，请稍后重试。已保留你的选择。”；失败阶段、原始错误码/操作和文件路径只写入日志，不提供逐任务结果操作。

本次功能入口限定在 GUI 任务设置中，TUI `/import task` 保持原有实现和行为。

## 导出语义

- 已加载任务使用内存状态生成快照；未加载的任务从磁盘读取到独立的临时对象。
- 逐个任务序列化，并流式写入同一个 ZIP。
- 运行中的任务不暂停，每个任务记录其读取时的状态；多个任务不是跨任务同时刻的事务快照。
- 先写临时 ZIP，再重命名为最终文件。失败不会留下一个伪装成成功结果的部分任务包。
- 导出说明使用三行 info 框，明确包含内容、排除内容和运行中快照语义。选择按钮为“全选 / 取消”。
- 显示处理中状态及最终任务数量，“打开所在文件夹”放在底部“关闭”左侧。

## 实现位置与验证

- `src/main/utils/task-bundle.ts`：文件格式、流式读写、完整性校验和导入状态归一化。
- `src/main/aikernel/task/transfer.ts`：整批导入和批量导出。
- `TaskManagerState.commitImportedTasks()`：任务文件及索引的整批提交与失败回滚。
- `src/main/utils/task-transfer-ipc.ts` / `task-transfer-service.ts`：OpenDesk 任务包导入导出的文件对话框、预览生命周期、主窗口来源校验及操作互斥。
- `src/renderer/components/taskTransferDialog.js`：任务包导入/导出的选择、搜索、预览、处理状态、结果和键盘焦点。
- `src/main/utils/migration/codex/index.ts`：Codex 会话/记忆/Skill 的预览解析与迁移实现（通过 `CodexMigrationPorts` 注入 aikernel 能力）。
- `src/main/utils/migration/codex/discovery.ts` / `session.ts` / `projection.ts`：Codex 本地发现、JSONL/ZST 会话读取（含分页合并）与记录模式投影。
- `src/main/utils/migration/codex/service.ts` / `ipc.ts`：Codex 预览 token 生命周期、来源参数校验、原生文件/目录选择框与 `codexMigration:*` IPC。
- `src/main/services/codex-migration.ts`：组合层适配器，将 `TaskManagerState`、`deserializeTaskData`、工具结果外置、`FactorialMemoryStore` 与 `Skill.parseMd` 绑定到迁移端口。
- `src/main/utils/skill-directory.ts`：用户技能目录（`apps/skills/resources`）的唯一实现，供迁移与 `skillRegistry` 共用。
- `src/main/applications/settings/service.ts` / `src/main/handlers/setting.ts`：设置侧 `setting:completeAgentMigration` 接口，负责迁移后的技能运行时刷新。
- `src/renderer/components/codexMigrationDialog.js`：Codex 迁移页内模态弹窗（来源选择、预览选择、结果展示、键盘焦点），导入后调用设置接口完成收尾。

自动测试覆盖格式往返、旧 JSON、大任务和大批量、损坏的 ZIP、虚假 ZIP 大小、整批回滚、活动目标暂停、立即重启恢复、重复导入生成不同 ID 和 renderer 交互。
相关既有测试包括 TUI 导入、懒加载、持久化、单任务导出及设置页语言切换。
GUI 验证使用独立配置目录；可预设原生文件对话框返回路径，其余 renderer、preload、IPC、任务管理器和存储使用真实实现。
