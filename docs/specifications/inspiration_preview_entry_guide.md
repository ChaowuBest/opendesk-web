# 灵感案例：新增 PreviewEntry 类型的完整步骤

本文说明怎样给灵感案例的 `previewEntries` 增加一种新的预览方式。规范本身见 [inspiration_spec.md](./inspiration_spec.md) 4.2 节，本文只讲「改哪里、按什么顺序改、怎么验证」。

## 1. 先分清两种改动

`previewEntries[].type` 表示的是**行为**，不是文件格式：

| 改动                | 什么时候走这条路                               | 要动的地方                                    |
| ------------------- | ---------------------------------------------- | --------------------------------------------- |
| A. 给 `file` 加格式 | 新格式仍然「读取案例包里的一个文件并展示」     | 扩展名表、预览协议、渲染层，类型联合不变      |
| B. 新增行为类型     | 需要新的展示方式或新的主进程能力（如启动进程） | 类型联合、主进程解析、IPC、渲染层、文案、校验 |

优先使用 A。旧客户端遇到未登记的文件扩展名会拒绝整个案例，发布新格式案例前须确认客户端已支持。路径 B 的未知条目在旧客户端显示为「暂不支持」。

两种改动都**不升级** manifest 的 `schemaVersion`，也不兼容旧写法。

## 2. 代码地图

| 文件                                                     | 职责                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------ |
| `src/main/applications/inspiration/common.ts`            | 条目 schema、已知类型表、file 扩展名表、预览内容类型         |
| `src/main/applications/inspiration/prepare.ts`           | 运行时把条目解析成预览内容或执行目标                         |
| `src/main/applications/inspiration/contracts.ts`         | 主进程内部的数据契约（预览执行目标、草稿等）                 |
| `src/main/applications/inspiration/preview-manager.ts`   | `web` / `command` 的进程启动、心跳回收                       |
| `src/main/applications/inspiration/preview-protocol.ts`  | `inspiration-preview://` 协议与 MIME 类型                    |
| `src/main/applications/inspiration/electron.ts`          | IPC 处理器注册                                               |
| `src/main/applications/inspiration/preload.ts`           | 渲染层桥 `window.inspirationAPI`                             |
| `src/main/applications/inspiration/renderer/global.d.ts` | 桥的类型声明                                                 |
| `src/main/applications/inspiration/renderer/page.ts`     | 详情页预览区的渲染                                           |
| `src/main/applications/inspiration/renderer/styles.css`  | 预览区样式                                                   |
| `src/main/applications/inspiration/case-lint.ts`         | 发布前校验（`scripts/validate-inspiration-cases.ts` 调用它） |
| `src/main/applications/inspiration/catalog.ts`           | 加载案例目录，校验 `file` 条目指向的文件存在                 |
| `src/main/applications/inspiration/locale/*.ts`          | 用户可见文案                                                 |

## 3. 路径 A：给 `file` 增加一种文件格式

以「新增 PDF 内嵌预览」为例，共 6 步。

### 第 1 步：先写测试（TDD）

- `src/tests/ut/node/inspiration/catalog.test.ts`：`inspirationPreviewFileTypeFor('manual.pdf')` 返回 `'pdf'`，不支持的扩展名仍返回 `undefined`。
- `src/tests/ut/inspiration/schema.test.ts`：带该扩展名的 `file` 条目通过校验。
- `src/tests/ut/node/inspiration/prepare.test.ts`：`getPreview` 对该文件返回预期的预览内容。
- `src/tests/ut/inspiration/preview-protocol.test.ts`：协议返回正确的 MIME 类型。
- `src/tests/ut/inspiration/page.test.ts`：渲染层按预期方式展示。

### 第 2 步：登记扩展名（`common.ts`）

1. 在 `InspirationPreviewFileType` 中按需增加预览类型。
2. 在 `previewFileExtensions` 中加入扩展名 → 预览类型的映射（键一律小写，查表时已统一转小写）。
3. 同步修改 `file` 条目 `superRefine` 里的报错文案，把新扩展名补进括号列表。

> 可内嵌脚本的格式（如 `svg`、`xml`）不要登记为图片：预览内容来自不可信的案例包。

### 第 3 步：补 MIME 类型（`preview-protocol.ts`）

仅对经案例协议加载的文件在 `previewMimeTypeFor` 中加入该扩展名。浏览器按 MIME 类型选择解码器，缺了会变成下载而不是显示。

### 第 4 步：主进程返回预览内容（`prepare.ts` 的 `getPreview`）

按预览类型选择返回值：

| 类别             | 返回值                               | 说明                                                                                    |
| ---------------- | ------------------------------------ | --------------------------------------------------------------------------------------- |
| 直接按 URL 加载  | `{ type, url }`                      | `html`、`image`。url 用 `inspirationPreviewUrl(caseId, relativePath)` 生成              |
| Office 只读预览  | `{ type: 'office', kind, filePath }` | PPTX、XLSX、DOCX、PDF 传经过校验的真实路径。CSV 传临时 XLSX 路径，截断时附带 `csvLimit` |
| 读取为字符串     | `{ type, content }`                  | `markdown`、`text`。超过 `MAX_PREVIEW_BYTES` 抛 `fileTooLarge`                          |
| 需要门控的富文本 | `{ type: 'text', content }`（降级）  | `markdown` 超过长度阈值时退回纯文本，避免渲染卡顿                                       |

如果新增了预览类型，同时更新 `InspirationPreviewContent` 联合类型（`common.ts`）。每个成员的 `type` 必须是单一字面量，否则渲染层无法按 `type` 收窄。

### 第 5 步：渲染层展示（`page.ts` 的 `_loadPreview` 与 `styles.css`）

1. 在 `getPreview` 结果的分支中增加新类型，注意每个分支都要先判断 `revision !== this._previewRevision || !this.isConnected`，避免快速切换时旧结果覆盖新预览。
2. 案例 HTML 和本地服务使用 `INSPIRATION_PREVIEW_PARTITION`，`webpreferences` 保持 `nodeIntegration=no,contextIsolation=yes`。Office 预览先调用 `officeHostAPI.prepare(kind)`，再在 `OPENDESK_OFFICE_PARTITION` 中加载自带的只读控件页。禁止在 Office 分区直接加载案例网页。
3. 样式写在 `styles.css`，选择器以 `.inspiration-preview-stage` 限定，避免影响详情页其他区域。

### 第 6 步：同步规格文档

更新 `inspiration_spec.md` 中 `previewEntries[].path` 一行的扩展名列表，以及文末验收表里的「预览渲染」「产物预览」两行。

## 4. 路径 B：新增一种行为类型

以新增假想类型 `vr`（字段：`title`、`description`、`scene`）为例。仍然先写测试再改实现，下面按依赖顺序列出。

### 第 1 步：schema 与类型（`common.ts`）

1. 在 `knownPreviewEntrySchema` 的 `discriminatedUnion` 中增加一个变体，字段用 `.strict()`，多写或漏写字段都按错误报告：

    ```ts
    z.object({ type: z.literal('vr'), ...previewEntryText, scene: InspirationAssetPathSchema }).strict();
    ```

2. 把 `'vr'` 加进 `knownInspirationPreviewEntryTypes`。这个数组同时决定两件事：扩展分支的拒绝名单（已知类型写错字段不能被静默降级）和发布前校验的报错文案。
3. 条目特有的约束写在同一个 `superRefine` 里，`path` 指向出问题的字段。
4. 如需导出便捷类型，仿照 `InspirationPreviewWebEntry` 用 `Extract<InspirationPreviewEntry, { type: 'vr' }>`。

### 第 2 步：主进程解析

1. `contracts.ts`：如果需要主进程执行，扩展 `InspirationPreviewTarget` 的 `entry` 类型。
2. `prepare.ts`：
    - 需要展示内容的，扩展 `getPreview` 的解析逻辑；
    - 需要主进程执行的，放宽 `resolvePreviewTarget` 的类型判断，让新类型也能交给预览管理器。
3. `preview-manager.ts`：需要进程、端口或心跳的，参照 `start` / `runCommand` 增加方法，并在方法入口再次校验 `target.entry.type`。

### 第 3 步：IPC 与桥

1. `electron.ts`：新增 `ipcMain.handle('inspiration:xxx', ...)`，统一经 `inspirationReply` 包装，入参先用 zod 校验。
2. `preload.ts`：在 `window.inspirationAPI` 上暴露同名方法。
3. `renderer/global.d.ts`：补类型声明。

只返回数据的类型不需要这一步，沿用 `getPreview` 即可。

### 第 4 步：渲染层

1. `page.ts`：
    - 预览标签行的按钮逻辑（`command` 显示「打开」按钮）按需增加分支；
    - `_loadPreview` 中增加新类型的展示分支；
    - 「在浏览器中打开」只对 `file` 条目显示，由 `preview.type === 'file'` 决定，一般不用改。
2. `styles.css`：补样式。

### 第 5 步：文案与本地化

新增的用户可见文案必须在 `locale/zh-cn.ts` 与 `locale/en-us.ts` 中同时登记，键名沿用 `renderer.inspiration.*` 前缀。错误码（如 `vrStartFailed`）如果要显示给用户，同样要补文案；只写日志的内部错误不需要。

### 第 6 步：发布前校验（`case-lint.ts`）

`lintInspirationCaseDirectory` 对未知类型的报错文案由 `knownInspirationPreviewEntryTypes` 自动生成，通常不用改。如果新类型引用了案例包内的文件，把路径加入存在性检查（参照 `record?.type === 'file'` 的分支）。

### 第 7 步：测试

| 测试文件                                                                     | 覆盖内容                                               |
| ---------------------------------------------------------------------------- | ------------------------------------------------------ |
| `src/tests/ut/inspiration/schema.test.ts`                                    | 新类型通过校验；字段写错时报错而不是降级为 unsupported |
| `src/tests/ut/node/inspiration/catalog.test.ts`                              | 新类型的完整案例可被加载                               |
| `src/tests/ut/node/inspiration/case-lint.test.ts`                            | 新类型通过发布前校验                                   |
| `src/tests/ut/node/inspiration/prepare.test.ts` 或 `preview-manager.test.ts` | 主进程解析与执行                                       |
| `src/tests/ut/inspiration/page.test.ts`                                      | 详情页展示                                             |
| `src/tests/ut/inspiration/community-electron.test.ts`                        | IPC 入参校验                                           |

### 第 8 步：文档

更新 `inspiration_spec.md`：4.2 节字段表中 `previewEntries[].type` 的取值、新增字段的说明行，以及文末验收表。

## 5. 验证命令

```bash
npm run typecheck
npm run lint
npm run build-cli
npm run build
# 主进程逻辑（node:test）
npm run test:node
# 渲染层与 schema（Jest）
npm test
# 校验案例包
node --import tsx scripts/validate-inspiration-cases.ts <案例目录或 catalog.json>
```

## 6. 兼容性与发布顺序

1. **先发 OpenDesk，再发使用新类型的案例包。** 旧版本遇到不认识的类型，会把条目显示成「当前版本暂不支持……请升级 OpenDesk 后重试」，不影响案例的其余预览和「做同款」。
2. **不升级 `schemaVersion`。** 类型是开放联合，新增类型属于向后兼容的扩展。
3. **已知类型不改名、不删字段。** 旧版本收到字段不匹配的已知类型条目时，整个 manifest 校验失败，案例不可用。
4. **发布案例前运行校验脚本。** 运行态为了容错会归一未知类型，只有校验脚本会把未知类型当作错误。

## 7. 检查清单

- [ ] `common.ts`：变体、`knownInspirationPreviewEntryTypes`、校验文案
- [ ] `prepare.ts`（及必要时 `contracts.ts`、`preview-manager.ts`）
- [ ] `electron.ts`、`preload.ts`、`renderer/global.d.ts`（仅新增 IPC 时）
- [ ] `page.ts`、`styles.css`
- [ ] `locale/zh-cn.ts`、`locale/en-us.ts`
- [ ] `case-lint.ts`（仅新类型引用文件时）
- [ ] 测试先行且全部通过
- [ ] `inspiration_spec.md` 已同步
- [ ] 案例包通过 `validate-inspiration-cases.ts`
