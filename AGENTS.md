# AGENTS.md

OpenDesk 是一个基于 Electron 的全能型 AI 工作站，同时提供 CLI 和 GUI 两种交互模式。
项目使用 TypeScript 编写，采用 Mulan PSL v2 开源协议。

## 开发命令

- 安装依赖: `npm install`
- 启动开发态桌面端: `npm run start`
- 构建 CLI: `npm run build-cli`
- 构建全部 (Electron): `npm run build`
- 运行 CLI: `npm run cli`
- 运行单元测试: `npm run test`
- 运行类型检查: `npm run typecheck`
- 运行代码检查: `npm run lint`
- 代码格式化: `npm run format`
- 架构检查: `npm run check:architecture`

### 开发规则

- 如果是定位 OpenDesk 的 bug，那么尽可能通过设计新的单元测试来复现这些问题，不要仅靠猜测。同样地，修复完 bug 之后要用你的单元测试进行回归，确保问题真正得到了解决；
- 在新特性的开发过程中要使用测试用例先行 (Test-Driven Development) 的模式;
- 从模块位置推导文件路径时，一律用 `fileURLToPath(new URL('...', import.meta.url))`，不要用 `URL.pathname`：后者返回百分号编码后的路径，而 CI 工作目录含空格（如 `oh-robot opendesk CI@build-3435`），会被编码成 `%20` 而拼出并不存在的路径。本地路径无空格时不会暴露该问题，所以改动这类代码后应当在含空格的路径下（例如 `git worktree add "/tmp/od ci check"` 后把改动拷进去）实际跑一次对应测试来确认；

### 代码审视

如果用户要求你审视本仓库的代码（包括gitcode/atomgit等上游同名仓库，即 xxx/OpenDesk 这种）的代码变更，比如审视某个 commit，或者暂存区代码，或者 PR 等，应该遵顼 [reviewguide.md](./docs/reviewguide.md) 中的代码审视规范来进行。

### 启动调试实例

当你在使用OpenDesk开发OpenDesk时，可能会因为OpenDesk的单实例锁导致无法启动新的 OpenDesk 实例以验证你的改动。这时候你可以设置环境变量

```
OPENDESK_DEBUG_MODE=1
```

然后再通过 `npm run start` 来启动一个独立的调试版本。该版本使用独立的实例锁，配置目录，并且图标会变为蓝色色调。你可以在这个调试版本中验证
你的功能修改是否符合预期。需要注意的是，如果该版本没有配置模型，你可以从 OpenDesk 主版本中把配置复制过来。

你需要 **非常谨慎** 在关闭调试实例时不要把主实例一起杀掉，尤其是出现在用 OpenDesk 开发 OpenDesk 的情况下。

## 验证变更

在完成代码修改后，必须运行以下命令确认构建通过：

```bash
npm run build-cli
npm run build
```

如果引入了新功能或修复了 bug，应当运行相关测试：

```bash
npm test
```

完成任务前，应当检查本次变更中的用户可见文本字面量（GUI/TUI/CLI、应用状态、错误提示、按钮文案等）是否已经接入本地化；如确认是内部日志、测试断言或不可本地化的协议字段，应在代码或回复中明确其边界。

## 测试规范

- Jest 单元测试放在 `src/tests/ut/**/*.test.ts`，搜索相关测试放在 `src/tests/ut/search/**/*.test.ts`，公共 `embedBrowserUse` 测试保留在 `src/common/embedBrowserUse/__tests__/**/*.test.ts`。
- 使用 `node:test`、`node:assert`、顶层 await 或手写 runner 的本地单元/轻集成测试，统一放在 `src/tests/ut/node/**/*.test.{js,ts}`，通过 `npm run test:node` 运行；不要再把这类测试放到业务源码目录的 `__tests__` 或 `test` 子目录中。注意 `npm test` / `npm run test:unit`（Jest）不含 `src/tests/ut/node/**` 下的用例。例外：需要 `jest.unstable_mockModule` 替换依赖（如 mock `@tailwindcss/vite` 后启动真实 Vite dev server）的轻集成测试只能放 Jest 侧，此时放在对应的 `src/tests/ut/<domain>/` 下，并在文件头注释里写明为何不能用 `node:test`。
- 可运行示例可以放在相邻领域目录下，但不要使用 `.test.*` 后缀，避免被测试脚本自动收集。
- 测试导入业务源码时，继续遵循 ESM 约定，源码相对导入使用 `.js` 后缀；需要直接导入 TypeScript 文件时由 `tsx` 承载。
- 新增测试入口脚本时必须用 `node --import tsx scripts/run-tests.ts <command> [args...]` 包裹（`npm test` / `test:unit` / `test:search` / `test:node` 等已内置）。它做两件事：把 `TMPDIR` 注入为测试专用临时目录（幂等，不清空——并行测试进程共享同一目录，清空会删掉别人正在用的临时目录），以及统一 node:test 的并发上限。这一步在 OpenHarmony 上是必需的：`TMPDIR` 缺省即家目录，`os.tmpdir()` 会退化到 `~`，未经包装的测试会把 `opendesk-xxx` 之类的临时目录堆在家目录根下。不要写成 `tsx scripts/run-tests.ts ...`：tsx 4.x 的 CLI 会在 `TMPDIR` 下 bind 一个 unix domain socket 作 IPC，而 OpenHarmony 的 HMDFS 家目录与沙箱内 `/tmp` 都不允许 bind unix socket，会直接 `listen EPERM` 崩在测试启动前；`--import tsx` 只挂载 loader，不建 IPC server。

## 开源协议

- 对于所有非测试源码文件，在创建的时候请你参考 `src/main/main.ts` 添加 Mulan PSL 开源协议头;
- 对于测试文件，请不要再顶部放任何开源协议;

## 架构设计

### embedBrowserUse 公共库

`src/common/embedBrowserUse/` 是通用的 CDP 浏览器自动化库，应当保持与特定 UI 框架（如 OpenDesk 的 task-view / 侧边栏）无关的设计。在修改 `embedBrowserUse` 时：

- **不要引入 OpenDesk 专用逻辑**。与 OpenDesk UI 强绑定的脚本生成、renderer 通信等逻辑应放在 `src/main/applications/browser/utils.ts`
- **使用依赖注入**。如果 `embedBrowserUse` 中的类需要与宿主 UI 框架通信，应通过接口（如 `BrowserScriptGenerators`）注入，而非硬编码
- **OpenDesk 专用实现**放在 `src/main/applications/browser/` 目录下

### 子系统设计说明

- 修改或新增 CLI 弹窗、输入区 prompt、全屏配置页、快捷键捕获页等任何可能产生焦点冲突的控件时，请先阅读 `docs/specifications/tui_prompt_queue.md`，并遵循其中的 TUI prompt 队列与焦点恢复规则。

## 代码风格

- **语言**: TypeScript strict mode
- **模块**: ES Modules (`"type": "module"`)，所有导入使用 `.js` 后缀
- **导入**: 始终使用顶层静态 import 语句，除非有充分理由需要动态导入
- **注释**: 不要删除现有代码中的注释，除非你明确被要求删除或重构相关代码。添加新代码时只为不显而易见的逻辑添加注释
- **缩进**: 4 空格
- **引号**: 单引号
- **分号**: 必须有
- **尾逗号**: 无
